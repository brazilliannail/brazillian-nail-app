import { prisma } from "@/lib/db";
import { nomeParaMensagem } from "@/lib/aniversarios-core";
import { hojeNoSalao } from "@/lib/mcp-consultas";
import { enviarParaContato, type ResultadoEnvio } from "@/lib/mensageria/envio-core";
import { somarDias } from "@/lib/mensageria/tempo";

/**
 * Automações ligadas aos agendamentos. Nenhuma função daqui lança erro para quem chamou: uma falha
 * de mensagem nunca pode impedir criar, cancelar ou remarcar um agendamento.
 */

export const TIPOS_AUTOMACAO = ["confirmacao_agendamento", "lembrete_dia_anterior", "aviso_cancelamento", "aviso_remarcacao"] as const;
export type TipoAutomacao = (typeof TIPOS_AUTOMACAO)[number];

export const NOMES_AUTOMACAO: Record<TipoAutomacao, string> = {
  confirmacao_agendamento: "Confirmação ao agendar",
  lembrete_dia_anterior: "Lembrete no dia anterior",
  aviso_cancelamento: "Aviso de cancelamento",
  aviso_remarcacao: "Aviso de remarcação",
};

const DIAS_PT = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const DIAS_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function formatarData(dataIso: string, idioma: string) {
  const [a, m, d] = dataIso.split("-").map(Number);
  const semana = new Date(Date.UTC(a, m - 1, d)).getUTCDay();
  const dd = String(d).padStart(2, "0");
  const mm = String(m).padStart(2, "0");
  return idioma === "en" ? `${DIAS_EN[semana]}, ${mm}/${dd}` : `${DIAS_PT[semana]}, ${dd}/${mm}`;
}

export function formatarHorario(minutos: number) {
  const h = Math.floor(minutos / 60);
  const m = minutos % 60;
  const sufixo = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${sufixo}`;
}

export type Placeholders = { nome: string; data: string; horario: string; servico: string; endereco: string; negocio: string };

export function renderizar(texto: string, p: Placeholders) {
  return texto.replace(/\{(nome|data|horario|servico|endereco|negocio)\}/g, (_, k: keyof Placeholders) => p[k]);
}

/** Dados de um agendamento no idioma do contato principal, prontos para texto e template. */
export async function dadosDoAgendamento(agendamentoId: string) {
  const ag = await prisma.agendamento.findUnique({
    where: { id: agendamentoId },
    select: {
      id: true,
      data: true,
      inicioMin: true,
      status: true,
      servico: { select: { nomePt: true, nomeEn: true } },
      cliente: {
        select: {
          id: true,
          nome: true,
          nomePreferencia: true,
          status: true,
          contatos: { where: { papel: "principal" }, select: { id: true, idioma: true } },
        },
      },
    },
  });
  if (!ag) return null;
  const contato = ag.cliente.contatos[0] ?? null;
  const idioma = contato?.idioma ?? "pt";
  const config = await prisma.configuracao.findUnique({ where: { id: 1 }, select: { negocioEndereco: true, negocioCidade: true, negocioEstado: true, negocioZip: true, negocioNomeCurto: true } });
  const endereco = config ? [config.negocioEndereco, config.negocioCidade, `${config.negocioEstado} ${config.negocioZip}`.trim()].filter(Boolean).join(", ") : "";
  const nome = nomeParaMensagem(ag.cliente.nome, ag.cliente.nomePreferencia);
  const placeholders = (lingua: string): Placeholders => ({
    nome,
    data: formatarData(ag.data, lingua),
    horario: formatarHorario(ag.inicioMin),
    servico: (lingua === "en" ? ag.servico?.nomeEn || ag.servico?.nomePt : ag.servico?.nomePt) ?? (lingua === "en" ? "your service" : "seu serviço"),
    endereco,
    negocio: config?.negocioNomeCurto ?? "Brazillian Nail",
  });
  return { agendamento: ag, contato, idioma, placeholders };
}

function textoNoIdioma(idioma: string, textoPt: string, textoEn: string, ph: (l: string) => Placeholders) {
  if (idioma === "en") return renderizar(textoEn, ph("en"));
  if (idioma === "bilingue") return `${renderizar(textoPt, ph("pt"))}\n\n${renderizar(textoEn, ph("en"))}`;
  return renderizar(textoPt, ph("pt"));
}

function chaveDe(tipo: string, ag: { id: string; data: string; inicioMin: number }) {
  if (tipo === "confirmacao_agendamento" || tipo === "aviso_cancelamento") return `${tipo}:${ag.id}`;
  return `${tipo}:${ag.id}:${ag.data}:${ag.inicioMin}`;
}

type Opcoes = { automatico: boolean; tipoRegistro?: string; chave?: string };

/** Envia a mensagem de um tipo para o contato principal do agendamento. */
export async function enviarMensagemDoAgendamento(tipo: TipoAutomacao, agendamentoId: string, opcoes: Opcoes): Promise<ResultadoEnvio | null> {
  const dados = await dadosDoAgendamento(agendamentoId);
  if (!dados?.contato) return null;
  if (dados.agendamento.cliente.status !== "ativa") return null;
  const automacao = await prisma.automacaoMensagem.findUnique({ where: { tipo } });
  if (!automacao) return null;
  const { agendamento: ag, idioma, placeholders } = dados;
  const ph = placeholders(idioma === "en" ? "en" : "pt");
  return enviarParaContato({
    tipo: opcoes.tipoRegistro ?? tipo,
    automatico: opcoes.automatico,
    contatoId: dados.contato.id,
    agendamentoId: ag.id,
    chave: opcoes.chave ?? chaveDe(tipo, ag),
    texto: textoNoIdioma(idioma, automacao.textoPt, automacao.textoEn, placeholders),
    template: { nome: automacao.templateWhatsapp, parametros: [ph.nome, ph.data, ph.horario, ph.servico] },
    exigeReceberLembretes: tipo === "lembrete_dia_anterior",
  });
}

/** Gancho chamado pela agenda depois de criar, cancelar ou remarcar. Nunca lança erro. */
export async function notificarEventoAgendamento(tipo: TipoAutomacao, agendamentoId: string) {
  try {
    const modo = await prisma.configuracao.findUnique({ where: { id: 1 }, select: { mensageriaModo: true } });
    if (!modo || modo.mensageriaModo === "desligado") return null;
    return await enviarMensagemDoAgendamento(tipo, agendamentoId, { automatico: true });
  } catch (e) {
    console.error(`[mensageria] falha ao notificar ${tipo} de ${agendamentoId}:`, e);
    return null;
  }
}

const STATUS_COM_LEMBRETE = ["aguardando", "confirmado"];

/** Rotina diária: lembrete dos agendamentos do dia seguinte (fuso do salão). */
export async function enviarLembretesDoDiaSeguinte(agora = new Date()) {
  const config = await prisma.configuracao.findUnique({ where: { id: 1 }, select: { mensageriaModo: true, lembretesAtivarDiaAnterior: true } });
  const data = somarDias(hojeNoSalao(agora).data, 1);
  if (!config || config.mensageriaModo === "desligado") return { data, modo: config?.mensageriaModo ?? "desligado", total: 0, enviados: 0, bloqueados: 0, duplicados: 0, falhas: 0 };
  const automacao = await prisma.automacaoMensagem.findUnique({ where: { tipo: "lembrete_dia_anterior" }, select: { ativo: true } });
  const agendamentos =
    automacao?.ativo && config.lembretesAtivarDiaAnterior
      ? await prisma.agendamento.findMany({ where: { data, status: { in: STATUS_COM_LEMBRETE } }, orderBy: { inicioMin: "asc" }, select: { id: true } })
      : [];
  const resumo = { data, modo: config.mensageriaModo, total: agendamentos.length, enviados: 0, bloqueados: 0, duplicados: 0, falhas: 0 };
  for (const ag of agendamentos) {
    try {
      const r = await enviarMensagemDoAgendamento("lembrete_dia_anterior", ag.id, { automatico: true });
      const s = r?.resultados ?? [];
      if (s.some((x) => x.status === "enviada")) resumo.enviados += 1;
      else if (s.some((x) => x.status === "falhou")) resumo.falhas += 1;
      else if (s.length > 0 && s.every((x) => x.status === "duplicada")) resumo.duplicados += 1;
      else resumo.bloqueados += 1;
    } catch (e) {
      resumo.falhas += 1;
      console.error(`[mensageria] lembrete ${ag.id}:`, e);
    }
  }
  return resumo;
}

/** Lembrete pedido por voz ("envie um lembrete para a Maria"): não depende da automação estar
 * ligada, mas respeita modo, consentimento, limite e não duplica no mesmo dia. */
export async function enviarLembreteManual(agendamentoId: string, agora = new Date()) {
  const ag = await prisma.agendamento.findUnique({ where: { id: agendamentoId }, select: { id: true, data: true, inicioMin: true, status: true } });
  if (!ag) throw new Error("Agendamento não encontrado. Use consultar_agenda_do_dia para obter o id.");
  if (!STATUS_COM_LEMBRETE.includes(ag.status)) throw new Error(`Agendamento com status "${ag.status}" não recebe lembrete.`);
  const hoje = hojeNoSalao(agora).data;
  return enviarMensagemDoAgendamento("lembrete_dia_anterior", ag.id, {
    automatico: false,
    tipoRegistro: "lembrete_manual",
    chave: `lembrete_manual:${ag.id}:${ag.data}:${ag.inicioMin}:${hoje}`,
  });
}
