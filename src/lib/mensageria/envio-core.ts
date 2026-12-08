import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { whatsappHref } from "@/lib/mensagens";
import { estimarCustoMicro, MICRO_POR_CENTAVO, segmentosSms, type FormaEnvio } from "@/lib/mensageria/custos";
import { obterProvedor, paraE164 } from "@/lib/mensageria/provedor";
import { intervaloDoMes, mesNoSalao } from "@/lib/mensageria/tempo";

/**
 * Motor único de envio. Toda mensagem automática ou pedida por voz passa por aqui, nesta ordem:
 * 1. chave geral (configuracoes.mensageria_modo): "desligado" bloqueia tudo;
 * 2. automação ligada (só para envios automáticos);
 * 3. descadastro (STOP/PARAR) e consentimento do canal;
 * 4. modo "teste": só números da lista de teste;
 * 5. provedor configurado (credenciais);
 * 6. não duplicação (chave única por envio e canal);
 * 7. limite mensal de custo;
 * 8. registro no histórico ANTES de chamar o provedor, atualizado com o resultado.
 */

export type ModoMensageria = "desligado" | "teste" | "producao";
export type Canal = "whatsapp" | "sms";

export type PedidoEnvio = {
  tipo: string;
  automatico: boolean;
  contatoId: string;
  agendamentoId?: string | null;
  lembreteId?: string | null;
  /** Identifica o envio; a mesma chave (por canal) nunca é enviada duas vezes. */
  chave: string;
  /** Texto final no idioma do contato (SMS, WhatsApp livre e histórico). */
  texto: string;
  /** Template do WhatsApp (nome-base) e parâmetros {{1}}, {{2}}... Sem template, o WhatsApp só
   * envia texto livre se a cliente escreveu nas últimas 24h. */
  template?: { nome: string; parametros: string[] } | null;
  /** Lembretes respeitam também "receber lembretes" do contato. */
  exigeReceberLembretes?: boolean;
};

export type ResultadoCanal = {
  canal: Canal;
  status: "enviada" | "bloqueada" | "duplicada" | "falhou";
  motivo?: string;
  mensagemId?: string;
  custoEstimadoMicro?: number;
};

export type ResultadoEnvio = {
  resultados: ResultadoCanal[];
  enviada: boolean;
  alertaLimite: boolean;
  linkManual: string | null;
};

export const MOTIVOS: Record<string, string> = {
  envio_desligado: "Envio automático desligado (modo desligado).",
  automacao_desligada: "Esta automação está desligada.",
  descadastrado: "A cliente pediu para não receber mensagens (STOP/PARAR).",
  sem_consentimento: "Sem consentimento registrado para este canal.",
  nao_recebe_lembretes: "O contato está marcado para não receber lembretes.",
  telefone_invalido: "Telefone inválido.",
  fora_da_lista_de_teste: "Modo de teste: número fora da lista de teste.",
  provedor_nao_configurado: "Integração ainda não configurada (faltam credenciais).",
  canal_nao_configurado: "Canal ainda não configurado no provedor.",
  fora_da_janela_24h: "WhatsApp: mensagem livre só é permitida até 24h depois da última mensagem da cliente.",
  limite_mensal_atingido: "Limite mensal de custo atingido; envios pagos suspensos.",
  sem_contato: "Cliente sem contato principal.",
};

export async function configMensageria() {
  const c = await prisma.configuracao.findUnique({
    where: { id: 1 },
    select: { mensageriaModo: true, mensageriaLimiteMensalCentavos: true, mensageriaAlertaPercentual: true, mensageriaNumerosTeste: true },
  });
  let numerosTeste: string[] = [];
  try {
    numerosTeste = JSON.parse(c?.mensageriaNumerosTeste ?? "[]");
  } catch {
    numerosTeste = [];
  }
  return {
    modo: (c?.mensageriaModo ?? "desligado") as ModoMensageria,
    limiteMensalCentavos: c?.mensageriaLimiteMensalCentavos ?? 1000,
    alertaPercentual: c?.mensageriaAlertaPercentual ?? 80,
    numerosTeste: numerosTeste.map((n) => paraE164(n)).filter((n): n is string => Boolean(n)),
  };
}

const STATUS_QUE_CONTAM = ["enviando", "enviada", "entregue", "lida"];

/** Gasto do mês (micro-US$): custo real quando o provedor informou, senão o estimado. */
export async function gastoDoMesMicro(mes = mesNoSalao()) {
  const { inicio, fim } = intervaloDoMes(mes);
  const linhas = await prisma.mensagemLog.findMany({
    where: { direcao: "saida", provedor: { not: null }, statusMensagem: { in: STATUS_QUE_CONTAM }, preparadoEm: { gte: inicio, lt: fim } },
    select: { custoEstimadoMicro: true, custoRealMicro: true },
  });
  return linhas.reduce((s, l) => s + (l.custoRealMicro ?? l.custoEstimadoMicro), 0);
}

/** A cliente escreveu pelo WhatsApp nas últimas 24h? (janela de atendimento da Meta) */
export async function janelaWhatsappAberta(contatoId: string, agora = new Date()) {
  const ultima = await prisma.mensagemLog.findFirst({
    where: { contatoId, direcao: "entrada", canal: "whatsapp", preparadoEm: { gte: new Date(agora.getTime() - 24 * 3600_000) } },
    select: { id: true },
  });
  return Boolean(ultima);
}

function idiomaTemplate(idioma: string, nomeBase: string) {
  if (idioma === "en") return { nome: nomeBase, idioma: "en_US" as const };
  if (idioma === "bilingue") return { nome: `${nomeBase}_bilingue`, idioma: "pt_BR" as const };
  return { nome: nomeBase, idioma: "pt_BR" as const };
}

function erroUnico(e: unknown): e is { code: "P2002" } {
  return typeof e === "object" && e !== null && "code" in e && (e as { code: string }).code === "P2002";
}

type NovoLog = Omit<Prisma.MensagemLogUncheckedCreateInput, "id" | "numeroSequencial">;

/** Cria uma linha no histórico (id sequencial MSG-000001, como o fluxo manual). Retorna null se a
 * chave de envio já existir (outro processo registrou o mesmo envio). */
export async function criarLogMensagem(data: NovoLog): Promise<string | null> {
  for (let tentativa = 1; tentativa <= 4; tentativa += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        const ag = await tx.mensagemLog.aggregate({ _max: { numeroSequencial: true } });
        const numeroSequencial = (ag._max.numeroSequencial ?? 0) + 1;
        const id = `MSG-${String(numeroSequencial).padStart(6, "0")}`;
        await tx.mensagemLog.create({ data: { ...data, id, numeroSequencial } });
        return id;
      });
    } catch (e) {
      if (!erroUnico(e)) throw e;
      if (data.chaveEnvio && (await prisma.mensagemLog.findUnique({ where: { chaveEnvio: data.chaveEnvio }, select: { id: true } }))) return null;
      if (data.idExterno && (await prisma.mensagemLog.findUnique({ where: { idExterno: data.idExterno }, select: { id: true } }))) return null;
      if (tentativa === 4) throw e;
    }
  }
  return null;
}

export async function enviarParaContato(pedido: PedidoEnvio): Promise<ResultadoEnvio> {
  const contato = await prisma.contato.findUnique({
    where: { id: pedido.contatoId },
    select: {
      id: true,
      clienteId: true,
      telefone: true,
      idioma: true,
      canalPreferido: true,
      receberLembretes: true,
      consentimentoWhatsapp: true,
      consentimentoSms: true,
      descadastradoEm: true,
    },
  });
  if (!contato) return { resultados: [], enviada: false, alertaLimite: false, linkManual: null };
  const linkManual = whatsappHref(contato.telefone, pedido.texto) || null;
  const canais: Canal[] = contato.canalPreferido === "sms" ? ["sms"] : contato.canalPreferido === "ambos" ? ["whatsapp", "sms"] : ["whatsapp"];
  const bloquear = (motivo: string): ResultadoEnvio => ({
    resultados: canais.map((canal) => ({ canal, status: "bloqueada", motivo })),
    enviada: false,
    alertaLimite: false,
    linkManual,
  });

  const config = await configMensageria();
  if (config.modo === "desligado") return bloquear("envio_desligado");
  if (pedido.automatico) {
    const automacao = await prisma.automacaoMensagem.findUnique({ where: { tipo: pedido.tipo }, select: { ativo: true } });
    if (!automacao?.ativo) return bloquear("automacao_desligada");
  }
  if (contato.descadastradoEm) return bloquear("descadastrado");
  if (pedido.exigeReceberLembretes && !contato.receberLembretes) return bloquear("nao_recebe_lembretes");
  const para = paraE164(contato.telefone);
  if (!para) return bloquear("telefone_invalido");
  if (config.modo === "teste" && !config.numerosTeste.includes(para)) return bloquear("fora_da_lista_de_teste");
  const provedor = obterProvedor();
  if (!provedor) return bloquear("provedor_nao_configurado");

  const limiteMicro = config.limiteMensalCentavos * MICRO_POR_CENTAVO;
  let gasto = await gastoDoMesMicro();
  let alertaLimite = false;
  const resultados: ResultadoCanal[] = [];

  for (const canal of canais) {
    const consentido = canal === "whatsapp" ? contato.consentimentoWhatsapp : contato.consentimentoSms;
    if (!consentido) {
      resultados.push({ canal, status: "bloqueada", motivo: "sem_consentimento" });
      continue;
    }
    if (canal === "whatsapp" ? !provedor.whatsappDisponivel() : !provedor.smsDisponivel()) {
      resultados.push({ canal, status: "bloqueada", motivo: "canal_nao_configurado" });
      continue;
    }
    let forma: FormaEnvio = canal === "sms" ? "sms" : pedido.template ? "whatsapp_template" : "whatsapp_texto";
    if (forma === "whatsapp_texto" && !(await janelaWhatsappAberta(contato.id))) {
      resultados.push({ canal, status: "bloqueada", motivo: "fora_da_janela_24h" });
      continue;
    }
    // Dentro da janela de 24h, um envio com template pode sair como texto livre? Não: mantemos o
    // template (botões e texto aprovados), que é o que a cliente espera ver.
    if (canal === "whatsapp" && pedido.template) forma = "whatsapp_template";

    const chave = `${pedido.chave}:${canal}`;
    const existente = await prisma.mensagemLog.findUnique({ where: { chaveEnvio: chave }, select: { id: true, statusMensagem: true } });
    if (existente && existente.statusMensagem !== "falhou") {
      resultados.push({ canal, status: "duplicada", mensagemId: existente.id });
      continue;
    }
    if (existente) {
      // Falha anterior: libera a chave para uma nova tentativa, preservando a linha da falha.
      await prisma.mensagemLog.update({ where: { id: existente.id }, data: { chaveEnvio: `${chave}:falhou:${existente.id}` } });
    }

    const custo = estimarCustoMicro(forma, pedido.texto);
    if (gasto + custo > limiteMicro) {
      resultados.push({ canal, status: "bloqueada", motivo: "limite_mensal_atingido" });
      continue;
    }

    const id = await criarLogMensagem({
      clienteId: contato.clienteId,
      contatoId: contato.id,
      lembreteId: pedido.lembreteId ?? null,
      agendamentoId: pedido.agendamentoId ?? null,
      canal,
      idioma: contato.idioma,
      textoPreparado: pedido.texto,
      statusMensagem: "enviando",
      tipo: pedido.tipo,
      direcao: "saida",
      provedor: provedor.nome,
      chaveEnvio: chave,
      segmentos: canal === "sms" ? segmentosSms(pedido.texto) : null,
      custoEstimadoMicro: custo,
      atualizadoEm: new Date(),
    });
    if (!id) {
      resultados.push({ canal, status: "duplicada" });
      continue;
    }

    try {
      const { idExterno } =
        forma === "whatsapp_template"
          ? await provedor.enviarWhatsappTemplate(para, { ...idiomaTemplate(contato.idioma, pedido.template!.nome), parametros: pedido.template!.parametros }, chave)
          : forma === "whatsapp_texto"
            ? await provedor.enviarWhatsappTexto(para, pedido.texto, chave)
            : await provedor.enviarSms(para, pedido.texto, chave);
      await prisma.mensagemLog.update({
        where: { id },
        data: { statusMensagem: "enviada", idExterno, enviadoEm: new Date(), confirmadoEm: new Date(), atualizadoEm: new Date() },
      });
      gasto += custo;
      if (gasto >= (limiteMicro * config.alertaPercentual) / 100) alertaLimite = true;
      resultados.push({ canal, status: "enviada", mensagemId: id, custoEstimadoMicro: custo });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await prisma.mensagemLog.update({ where: { id }, data: { statusMensagem: "falhou", erro: msg.slice(0, 500), atualizadoEm: new Date() } });
      resultados.push({ canal, status: "falhou", motivo: msg, mensagemId: id });
    }
  }

  return { resultados, enviada: resultados.some((r) => r.status === "enviada"), alertaLimite, linkManual };
}

/** Explica um resultado em português curto, bom para voz. */
export function descreverResultado(r: ResultadoEnvio) {
  return r.resultados.map((x) => {
    const canal = x.canal === "whatsapp" ? "WhatsApp" : "SMS";
    if (x.status === "enviada") return `${canal}: enviada.`;
    if (x.status === "duplicada") return `${canal}: já tinha sido enviada antes (não reenviei).`;
    if (x.status === "falhou") return `${canal}: falhou (${x.motivo}).`;
    return `${canal}: não enviada. ${MOTIVOS[x.motivo ?? ""] ?? x.motivo ?? ""}`.trim();
  });
}
