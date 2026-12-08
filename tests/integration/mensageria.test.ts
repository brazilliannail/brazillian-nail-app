import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { hojeNoSalao } from "@/lib/mcp-consultas";
import { provedorMemoria } from "@/lib/mensageria/provedor";
import { enviarLembretesDoDiaSeguinte, notificarEventoAgendamento } from "@/lib/mensageria/automacoes";
import { processarEventoTelnyx } from "@/lib/mensageria/respostas";
import { somarDias } from "@/lib/mensageria/tempo";
import { POST as webhookPost } from "@/app/api/mensagens/webhook/route";
import { GET as cronGet } from "@/app/api/cron/lembretes/route";
import MensagensPage from "@/app/mensagens/page";
import { CHAVE, chamarFerramenta, conectarMcp } from "../helpers/mcp-cliente";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

// Tudo aqui roda no PostgreSQL em memória e no provedor em memória: nenhuma mensagem sai do
// processo e nenhum dado real é tocado. Telefones fictícios (555-01xx).
let token = "";
const chamar = (name: string, args: object) => chamarFerramenta(token, name, args);
const provedor = provedorMemoria();
const HOJE = hojeNoSalao().data;
const AMANHA = somarDias(HOJE, 1);
const FONE_TESTE = "+1 407 555 0101";
const E164_TESTE = "+14075550101";

async function config(dados: Parameters<typeof prisma.configuracao.update>[0]["data"]) {
  await prisma.configuracao.update({ where: { id: 1 }, data: dados });
}

async function automacao(tipo: string, ativo: boolean) {
  await prisma.automacaoMensagem.update({ where: { tipo }, data: { ativo } });
}

async function novaCliente(nome: string, telefone = FONE_TESTE, extra: object = {}) {
  const r = await chamar("cadastrar_cliente", { nome, telefone, ...extra });
  expect(r.isError).toBeFalsy();
  return r.structuredContent!.id as string;
}

let horaLivre = 9 * 60;
async function novoAgendamento(clienteId: string, data = AMANHA) {
  const inicio = horaLivre;
  horaLivre += 30;
  const hhmm = `${String(Math.floor(inicio / 60)).padStart(2, "0")}:${String(inicio % 60).padStart(2, "0")}`;
  const r = await chamar("criar_agendamento", { clienteId, data, inicio: hhmm, fim: `${String(Math.floor((inicio + 30) / 60)).padStart(2, "0")}:${String((inicio + 30) % 60).padStart(2, "0")}` });
  expect(r.isError, r.content?.[0]?.text).toBeFalsy();
  return r.structuredContent!.agendamento.id as string;
}

beforeAll(async () => {
  vi.stubEnv("MCP_CHAVE_ACESSO", CHAVE);
  token = (await conectarMcp()).access_token;
  vi.unstubAllEnvs();
});

beforeEach(() => {
  vi.stubEnv("MCP_CHAVE_ACESSO", CHAVE);
  provedor.limpar();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await config({ mensageriaModo: "desligado", mensageriaNumerosTeste: "[]", mensageriaLimiteMensalCentavos: 1000 });
  await prisma.automacaoMensagem.updateMany({ data: { ativo: false } });
});

describe("aniversariantes", () => {
  it("lista por data e período, com 29/02 em 28/02 nos anos não bissextos, sem inativas", async () => {
    const ana = await novaCliente("Ana Aniversário", "+1 407 555 0111", { aniversarioDia: 15, aniversarioMes: 3, aniversarioAno: 1990, idioma: "en", nomePreferencia: "Aninha" });
    await novaCliente("Bia Bissexta", "+1 407 555 0112", { aniversarioDia: 29, aniversarioMes: 2 });
    await novaCliente("Carla Réveillon", "+1 407 555 0113", { aniversarioDia: 1, aniversarioMes: 1 });
    const inativa = await novaCliente("Duda Inativa", "+1 407 555 0114", { aniversarioDia: 15, aniversarioMes: 3 });
    await chamar("alterar_status_cliente", { clienteId: inativa, ativa: false, confirmacao: true });

    const dia = (await chamar("listar_aniversariantes", { data: "2031-03-15" })).structuredContent!;
    expect(dia.total).toBe(1);
    expect(dia.aniversariantes[0]).toMatchObject({ id: ana, nome: "Ana Aniversário", nomePreferencia: "Aninha", aniversario: "15/03", idioma: "en", telefone: "+1 407 555 0111", canalPreferido: "whatsapp" });
    expect(JSON.stringify(dia)).not.toContain("1990"); // nunca expõe ano/idade

    expect((await chamar("listar_aniversariantes", { data: "2031-03-15", incluirInativas: true })).structuredContent!.total).toBe(2);
    expect((await chamar("listar_aniversariantes", { data: "2031-02-28" })).structuredContent!.aniversariantes.map((a: { nome: string }) => a.nome)).toEqual(["Bia Bissexta"]);
    expect((await chamar("listar_aniversariantes", { data: "2032-02-28" })).structuredContent!.total).toBe(0);
    expect((await chamar("listar_aniversariantes", { data: "2032-02-29" })).structuredContent!.total).toBe(1);

    const virada = (await chamar("listar_aniversariantes", { dataInicio: "2031-12-30", dataFim: "2032-01-02" })).structuredContent!;
    expect(virada.aniversariantes.map((a: { nome: string; data: string }) => [a.nome, a.data])).toEqual([["Carla Réveillon", "2032-01-01"]]);
    expect((await chamar("listar_aniversariantes", { dataInicio: "2031-02-01", dataFim: "2031-01-01" })).isError).toBe(true);
  });

  it("prepara mensagem e link wa.me no idioma da cliente, sem enviar nada", async () => {
    const id = await novaCliente("Eva English", "(407) 555-0115", { idioma: "en", aniversarioDia: 10, aniversarioMes: 10 });
    const r = (await chamar("preparar_mensagem_aniversario", { clienteId: id })).structuredContent!;
    expect(r.mensagem).toMatch(/^Happy birthday, Eva!/);
    expect(r.linkWhatsapp).toMatch(/^https:\/\/wa\.me\/14075550115\?text=Happy/);
    const pt = await novaCliente("Fernanda Souza", "+1 407 555 0116", { nomePreferencia: "Fê", idioma: "bilingue" });
    const bi = (await chamar("preparar_mensagem_aniversario", { clienteId: pt })).structuredContent!;
    expect(bi.mensagem).toContain("Feliz aniversário, Fê!");
    expect(bi.mensagem).toContain("Happy birthday, Fê!");
    const custom = (await chamar("preparar_mensagem_aniversario", { clienteId: pt, mensagem: "Parabéns, linda!" })).structuredContent!;
    expect(decodeURIComponent(custom.linkWhatsapp)).toContain("Parabéns, linda!");
    expect(provedor.enviados).toHaveLength(0);
  });

  it("aniversário e consentimento aparecem em buscar, cadastrar e editar cliente", async () => {
    const id = await novaCliente("Gabi Cadastro", "+1 407 555 0117", { aniversarioDia: 5, aniversarioMes: 6, consentimentoWhatsapp: true });
    let busca = (await chamar("buscar_cliente", { nome: "Gabi Cadastro" })).structuredContent!.clientes[0];
    expect(busca.aniversario).toEqual({ dia: 5, mes: 6, ano: null });
    expect(busca.contatos[0]).toMatchObject({ consentimentoWhatsapp: true, consentimentoSms: false, descadastrado: false, idioma: "pt" });

    const ed = (await chamar("editar_cliente", { clienteId: id, aniversarioDia: 7, aniversarioMes: 8, aniversarioAno: 1995, consentimentoSms: true })).structuredContent!;
    expect(ed).toMatchObject({ aniversario: { dia: 7, mes: 8, ano: 1995 }, consentimentoWhatsapp: true, consentimentoSms: true });
    expect((await chamar("editar_cliente", { clienteId: id, aniversarioDia: 7 })).isError).toBe(true);
    expect((await chamar("editar_cliente", { clienteId: id, aniversarioDia: 31, aniversarioMes: 2 })).isError).toBe(true);
    expect((await chamar("editar_cliente", { clienteId: id, removerAniversario: true })).structuredContent!.aniversario).toBeNull();
    busca = (await chamar("buscar_cliente", { nome: "Gabi Cadastro" })).structuredContent!.clientes[0];
    expect(busca.aniversario).toBeNull();
  });
});

describe("envio automático", () => {
  it("desligado (padrão): nada sai, nada é registrado, e o lembrete por voz devolve o link manual", async () => {
    const id = await novaCliente("Helena Desligado", FONE_TESTE, { consentimentoWhatsapp: true });
    const agId = await novoAgendamento(id);
    expect(provedor.enviados).toHaveLength(0);
    expect(await prisma.mensagemLog.count({ where: { agendamentoId: agId } })).toBe(0);

    expect((await chamar("enviar_lembrete", { agendamentoId: agId })).isError).toBe(true); // sem confirmação
    const r = (await chamar("enviar_lembrete", { agendamentoId: agId, confirmacao: true })).structuredContent!;
    expect(r.enviado).toBe(false);
    expect(r.detalhes[0]).toContain("desligado");
    expect(r.linkManual).toMatch(/^https:\/\/wa\.me\/14075550101/);
    expect(provedor.enviados).toHaveLength(0);
    expect((await enviarLembretesDoDiaSeguinte()).enviados).toBe(0);
  });

  it("modo teste: só números da lista, só com consentimento e só com a automação ligada; nunca duplica", async () => {
    await config({ mensageriaModo: "teste", mensageriaNumerosTeste: JSON.stringify([FONE_TESTE]) });
    const fora = await novaCliente("Iris Fora da Lista", "+1 407 555 0120", { consentimentoWhatsapp: true });
    const r1 = (await chamar("enviar_lembrete", { agendamentoId: await novoAgendamento(fora), confirmacao: true })).structuredContent!;
    expect(r1.detalhes[0]).toContain("lista de teste");

    const sem = await novaCliente("Júlia Sem Consentimento");
    const agSem = await novoAgendamento(sem);
    expect((await chamar("enviar_lembrete", { agendamentoId: agSem, confirmacao: true })).structuredContent!.detalhes[0]).toContain("consentimento");

    const ok = await novaCliente("Karen Teste", FONE_TESTE, { consentimentoWhatsapp: true, aniversarioDia: 1, aniversarioMes: 1 });
    const agOk = await novoAgendamento(ok); // confirmação ao agendar está desligada
    expect(provedor.enviados).toHaveLength(0);

    const r = (await chamar("enviar_lembrete", { agendamentoId: agOk, confirmacao: true })).structuredContent!;
    expect(r.enviado).toBe(true);
    expect(provedor.enviados).toHaveLength(1);
    expect(provedor.enviados[0]).toMatchObject({ canal: "whatsapp", para: E164_TESTE, template: { nome: "bn_lembrete_dia_anterior", idioma: "pt_BR" } });
    expect(provedor.enviados[0].template!.parametros[0]).toBe("Karen");

    const de_novo = (await chamar("enviar_lembrete", { agendamentoId: agOk, confirmacao: true })).structuredContent!;
    expect(de_novo.enviado).toBe(false);
    expect(de_novo.detalhes[0]).toContain("já tinha sido enviada");
    expect(provedor.enviados).toHaveLength(1);

    const log = await prisma.mensagemLog.findFirstOrThrow({ where: { agendamentoId: agOk } });
    expect(log).toMatchObject({ tipo: "lembrete_manual", provedor: "memoria", statusMensagem: "enviada", direcao: "saida", custoEstimadoMicro: 7400 });
  });

  it("automações ligadas: confirmação, remarcação, cancelamento e lembrete do dia anterior, sem duplicar", async () => {
    await config({ mensageriaModo: "teste", mensageriaNumerosTeste: JSON.stringify([E164_TESTE]) });
    for (const t of ["confirmacao_agendamento", "aviso_remarcacao", "aviso_cancelamento", "lembrete_dia_anterior"]) await automacao(t, true);
    const id = await novaCliente("Laura Automação", FONE_TESTE, { consentimentoWhatsapp: true, idioma: "en" });

    const agId = await novoAgendamento(id);
    expect(provedor.enviados.map((e) => e.template?.nome)).toEqual(["bn_confirmacao_agendamento"]);
    expect(provedor.enviados[0].template!.idioma).toBe("en_US");
    await notificarEventoAgendamento("confirmacao_agendamento", agId);
    expect(provedor.enviados).toHaveLength(1);

    // Outros testes deste arquivo também deixaram agendamentos de amanhã para o número de teste.
    const agora = new Date();
    const antes = provedor.enviados.length;
    const resumo = await enviarLembretesDoDiaSeguinte(agora);
    expect(resumo.data).toBe(AMANHA);
    expect(resumo.enviados).toBeGreaterThanOrEqual(1);
    expect(provedor.enviados.slice(antes).some((e) => e.template?.parametros[0] === "Laura")).toBe(true);
    const segunda = await enviarLembretesDoDiaSeguinte(agora);
    expect(segunda.enviados).toBe(0);
    expect(segunda.duplicados).toBe(resumo.enviados);

    const r = await chamar("remarcar_agendamento", { agendamentoId: agId, novaData: AMANHA, novoInicio: "16:00" });
    expect(r.isError, r.content?.[0]?.text).toBeFalsy();
    expect(provedor.enviados.at(-1)!.template!.nome).toBe("bn_aviso_remarcacao");
    // Novo horário = nova chave: o lembrete do dia anterior pode sair de novo para o horário novo.
    expect((await enviarLembretesDoDiaSeguinte(agora)).enviados).toBe(1);

    await chamar("alterar_status_agendamento", { agendamentoId: agId, status: "cancelado" });
    expect(provedor.enviados.at(-1)!.template!.nome).toBe("bn_aviso_cancelamento");
    expect(provedor.enviados.filter((e) => e.template?.parametros[0] === "Laura")).toHaveLength(5);
  });

  it("respeita o limite mensal e registra falhas, permitindo nova tentativa", async () => {
    await config({ mensageriaModo: "teste", mensageriaNumerosTeste: JSON.stringify([E164_TESTE]) });
    const gastoAtual = (await chamar("resumo_mensagens", {})).structuredContent!.totalUsd as number;
    // Limite que comporta exatamente mais um envio (US$ 0,0074).
    await config({ mensageriaLimiteMensalCentavos: Math.ceil((gastoAtual + 0.0074) * 100) });
    const id = await novaCliente("Marta Limite", FONE_TESTE, { consentimentoWhatsapp: true });
    const ag1 = await novoAgendamento(id);
    const ag2 = await novoAgendamento(id);

    provedor.falharProximo = "Telnyx 422: número inválido";
    const falha = (await chamar("enviar_lembrete", { agendamentoId: ag1, confirmacao: true })).structuredContent!;
    expect(falha.enviado).toBe(false);
    expect(falha.detalhes[0]).toContain("falhou");
    expect(await prisma.mensagemLog.findFirst({ where: { agendamentoId: ag1, statusMensagem: "falhou" } })).not.toBeNull();

    const retry = (await chamar("enviar_lembrete", { agendamentoId: ag1, confirmacao: true })).structuredContent!;
    expect(retry.enviado).toBe(true);
    const bloqueado = (await chamar("enviar_lembrete", { agendamentoId: ag2, confirmacao: true })).structuredContent!;
    expect(bloqueado.enviado).toBe(false);
    expect(bloqueado.detalhes[0]).toContain("Limite mensal");
    const resumo = (await chamar("resumo_mensagens", {})).structuredContent!;
    expect(resumo.alerta).toBe(true);
    expect(resumo.whatsapp.falhas).toBeGreaterThanOrEqual(1);
  });

  it("mensagem personalizada: WhatsApp livre só na janela de 24h; SMS conta segmentos", async () => {
    await config({ mensageriaModo: "teste", mensageriaNumerosTeste: JSON.stringify([E164_TESTE, "+14075550130"]) });
    const id = await novaCliente("Nina Janela", FONE_TESTE, { consentimentoWhatsapp: true });
    const fora = (await chamar("enviar_mensagem_personalizada", { clienteId: id, mensagem: "Oi, tudo bem?", confirmacao: true })).structuredContent!;
    expect(fora.enviado).toBe(false);
    expect(fora.detalhes[0]).toContain("24h");
    expect(fora.linkManual).toContain("wa.me");

    const contato = await prisma.contato.findFirstOrThrow({ where: { clienteId: id } });
    await prisma.mensagemLog.create({
      data: { id: "MSG-990001", numeroSequencial: 990001, clienteId: id, contatoId: contato.id, canal: "whatsapp", idioma: "pt", textoPreparado: "oi", statusMensagem: "recebida", direcao: "entrada", tipo: "resposta" },
    });
    const dentro = (await chamar("enviar_mensagem_personalizada", { clienteId: id, mensagem: "Oi, tudo bem?", confirmacao: true })).structuredContent!;
    expect(dentro.enviado).toBe(true);
    expect(provedor.enviados.at(-1)).toMatchObject({ canal: "whatsapp", texto: "Oi, tudo bem?" });

    const sms = await novaCliente("Olga SMS", "+1 407 555 0130", { canalPreferido: "sms", consentimentoSms: true });
    const texto = "Olá! Amanhã não abriremos por manutenção. Até já ".repeat(2);
    const r = (await chamar("enviar_mensagem_personalizada", { clienteId: sms, mensagem: texto, confirmacao: true })).structuredContent!;
    expect(r.enviado).toBe(true);
    const log = await prisma.mensagemLog.findFirstOrThrow({ where: { canal: "sms", clienteId: sms } });
    expect(log.segmentos).toBe(2); // acentos → UCS-2, 67 caracteres por segmento
    expect(log.custoEstimadoMicro).toBe(2 * 8500);
  });

  it("links manuais ficam no histórico sem custo", async () => {
    const id = await novaCliente("Paula Link", "+1 407 555 0140");
    const r = (await chamar("preparar_link_whatsapp", { clienteId: id, mensagem: "Seu horário está confirmado." })).structuredContent!;
    expect(r.linkWhatsapp).toMatch(/^https:\/\/wa\.me\/14075550140/);
    const log = await prisma.mensagemLog.findFirstOrThrow({ where: { clienteId: id } });
    expect(log).toMatchObject({ tipo: "link_manual", provedor: null, custoEstimadoMicro: 0, statusMensagem: "preparada" });
    expect(provedor.enviados).toHaveLength(0);
  });
});

describe("webhook e respostas das clientes", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const chavePublica = (publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(12).toString("base64");

  function requisicao(evento: object, opcoes: { assinar?: boolean; ts?: number } = {}) {
    const corpo = JSON.stringify(evento);
    const ts = String(opcoes.ts ?? Math.floor(Date.now() / 1000));
    const assinatura = sign(null, Buffer.from(`${ts}|${corpo}`), privateKey).toString("base64");
    return new Request("https://salao.example.test/api/mensagens/webhook", {
      method: "POST",
      headers: { "telnyx-timestamp": ts, "telnyx-signature-ed25519": opcoes.assinar === false ? "AAAA" : assinatura },
      body: corpo,
    });
  }
  const recebida = (id: string, de: string, texto: string, tipo = "WHATSAPP") => ({
    data: { event_type: "message.received", payload: { id, type: tipo, from: { phone_number: de }, ...(tipo === "SMS" ? { text: texto } : { body: { type: "text", text: { body: texto } } }) } },
  });

  it("exige chave pública e assinatura válida e recente", async () => {
    expect((await webhookPost(requisicao({}))).status).toBe(503);
    vi.stubEnv("TELNYX_PUBLIC_KEY", chavePublica);
    expect((await webhookPost(requisicao({}, { assinar: false }))).status).toBe(401);
    expect((await webhookPost(requisicao({}, { ts: Math.floor(Date.now() / 1000) - 600 }))).status).toBe(401);
    expect((await webhookPost(requisicao({ data: { event_type: "outro" } }))).status).toBe(200);
  });

  it("atualiza entrega, leitura e custo real; confirma, cancela e descadastra pelas respostas", async () => {
    vi.stubEnv("TELNYX_PUBLIC_KEY", chavePublica);
    await config({ mensageriaModo: "teste", mensageriaNumerosTeste: JSON.stringify([E164_TESTE]) });
    const id = await novaCliente("Rita Resposta", FONE_TESTE, { consentimentoWhatsapp: true });
    const ag1 = await novoAgendamento(id);
    await chamar("enviar_lembrete", { agendamentoId: ag1, confirmacao: true });
    const idExterno = provedor.enviados.at(-1)!.idExterno;

    await webhookPost(requisicao({ data: { event_type: "message.sent", payload: { id: idExterno, to: [{ status: "sent" }] } } }));
    await webhookPost(requisicao({ data: { event_type: "message.finalized", payload: { id: idExterno, to: [{ status: "delivered" }], cost: { amount: "0.0074", currency: "USD" } } } }));
    await webhookPost(requisicao({ data: { event_type: "message.read", payload: { id: idExterno, to: [{ status: "read" }] } } }));
    await webhookPost(requisicao({ data: { event_type: "message.sent", payload: { id: idExterno, to: [{ status: "sent" }] } } })); // atrasado: não volta
    const log = await prisma.mensagemLog.findUniqueOrThrow({ where: { idExterno } });
    expect(log).toMatchObject({ statusMensagem: "lida", custoRealMicro: 7400 });
    expect(log.entregueEm).not.toBeNull();

    await webhookPost(requisicao(recebida("in-1", "+14075550101", "1")));
    expect((await prisma.agendamento.findUniqueOrThrow({ where: { id: ag1 } })).status).toBe("confirmado");
    const repetido = await (await webhookPost(requisicao(recebida("in-1", "+14075550101", "1")))).json();
    expect(repetido.resultado.ignorado).toBe("já processada");

    await webhookPost(requisicao(recebida("in-2", "+1 (407) 555-0101", "Cancelar")));
    expect((await prisma.agendamento.findUniqueOrThrow({ where: { id: ag1 } })).status).toBe("cancelado");

    const desconhecido = await (await webhookPost(requisicao(recebida("in-3", "+14075559999", "1")))).json();
    expect(desconhecido.resultado.ignorado).toBe("número não cadastrado");

    await webhookPost(requisicao(recebida("in-4", E164_TESTE, "PARAR", "SMS")));
    const contato = await prisma.contato.findFirstOrThrow({ where: { clienteId: id } });
    expect(contato.descadastradoEm).not.toBeNull();
    const bloqueado = (await chamar("enviar_lembrete", { agendamentoId: await novoAgendamento(id), confirmacao: true })).structuredContent!;
    expect(bloqueado.detalhes[0]).toContain("STOP");

    const resumo = (await chamar("resumo_mensagens", {})).structuredContent!;
    expect(resumo.whatsapp.recebidas).toBeGreaterThanOrEqual(2);
    expect(resumo.sms.recebidas).toBeGreaterThanOrEqual(1);
  });

  it("com a mensageria desligada, respostas só são registradas (não mudam a agenda)", async () => {
    const id = await novaCliente("Sara Desligada", "+1 407 555 0150");
    const ag = await novoAgendamento(id);
    const r = await processarEventoTelnyx(recebida("in-9", "+14075550150", "1"));
    expect(r).toMatchObject({ acao: "modo não permite ações" });
    expect((await prisma.agendamento.findUniqueOrThrow({ where: { id: ag } })).status).toBe("aguardando");
  });
});

describe("rotina diária (cron)", () => {
  it("exige CRON_SECRET e não envia nada com a mensageria desligada", async () => {
    expect((await cronGet(new Request("https://salao.example.test/api/cron/lembretes"))).status).toBe(503);
    vi.stubEnv("CRON_SECRET", "segredo-de-teste-123");
    expect((await cronGet(new Request("https://salao.example.test/api/cron/lembretes", { headers: { authorization: "Bearer errado" } }))).status).toBe(401);
    const ok = await cronGet(new Request("https://salao.example.test/api/cron/lembretes", { headers: { authorization: "Bearer segredo-de-teste-123" } }));
    expect(ok.status).toBe(200);
    expect((await ok.json()).resumo).toMatchObject({ modo: "desligado", enviados: 0 });
    expect(provedor.enviados).toHaveLength(0);
  });
});

describe("tela Mensagens", () => {
  it("carrega resumo, automações (desligadas), credenciais ausentes e histórico", async () => {
    const elemento = await MensagensPage();
    const dados = elemento.props.dados;
    expect(dados.config.modo).toBe("desligado");
    expect(dados.automacoes.map((a: { tipo: string; ativo: boolean }) => [a.tipo, a.ativo])).toEqual([
      ["confirmacao_agendamento", false],
      ["lembrete_dia_anterior", false],
      ["aviso_cancelamento", false],
      ["aviso_remarcacao", false],
    ]);
    expect(Object.values(dados.credenciais).every((v) => v === false)).toBe(true);
    expect(dados.historico.length).toBeGreaterThan(0);
  });
});
