import { prisma } from "@/lib/db";
import { atualizarStatusAgendamento } from "@/lib/agenda-core";
import { hojeNoSalao } from "@/lib/mcp-consultas";
import { configMensageria, criarLogMensagem } from "@/lib/mensageria/envio-core";
import { paraE164 } from "@/lib/mensageria/provedor";
import { somarDias } from "@/lib/mensageria/tempo";

/**
 * Processa os webhooks da Telnyx: status de entrega/custo das mensagens enviadas e respostas das
 * clientes (botões ou texto: 1/SIM confirma, 2/CANCELAR cancela, STOP/PARAR descadastra).
 * O formato segue a documentação da Telnyx; campos ausentes são ignorados sem erro.
 */

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

const ORDEM_STATUS: Record<string, number> = { enviando: 1, enviada: 2, entregue: 3, lida: 4 };

function semAcento(t: string) {
  return t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

export type Intencao = "confirmar" | "cancelar" | "descadastrar" | "reativar" | null;

const CONFIRMAR = new Set(["1", "sim", "s", "confirmar", "confirmo", "confirmado", "confirmada", "ok", "yes", "y", "confirm", "confirmed"]);
const CANCELAR = new Set(["2", "cancelar", "cancela", "cancelo", "nao", "nao vou", "cancel", "no"]);
const DESCADASTRAR = new Set(["stop", "parar", "pare", "sair", "descadastrar", "unsubscribe", "stopall", "end", "quit"]);
const REATIVAR = new Set(["start", "unstop", "voltar", "reativar"]);

export function interpretarResposta(texto: string | undefined, botao?: string): Intencao {
  const b = botao ? semAcento(botao) : "";
  if (b.includes("confirm")) return "confirmar";
  if (b.includes("cancel")) return "cancelar";
  if (!texto) return null;
  // Respostas úteis são curtas; cortar antes evita custo alto com textos enormes.
  const base = semAcento(texto.slice(0, 60));
  let fim = base.length;
  while (fim > 0 && ".!?,;: ".includes(base[fim - 1])) fim -= 1;
  const t = base.slice(0, fim);
  if (DESCADASTRAR.has(t)) return "descadastrar";
  if (REATIVAR.has(t)) return "reativar";
  if (CONFIRMAR.has(t)) return "confirmar";
  if (CANCELAR.has(t)) return "cancelar";
  return null;
}

/** Texto e botão de uma mensagem recebida (SMS ou WhatsApp, texto ou botão). */
function conteudoRecebido(payload: Json) {
  const body = obj(payload.body);
  const button = obj(body.button);
  const interactive = obj(body.interactive);
  const reply = obj(interactive.button_reply);
  const texto = str(payload.text) ?? str(obj(body.text).body) ?? str(button.text) ?? str(reply.title);
  const botao = str(button.payload) ?? str(reply.id) ?? str(button.text) ?? str(reply.title);
  return { texto, botao: str(button.payload) || str(reply.id) ? botao : undefined };
}

function digitos(t: string) {
  return t.replace(/\D/g, "").slice(-10);
}

async function contatoPorTelefone(telefone: string) {
  const alvo = digitos(telefone);
  if (alvo.length < 10) return null;
  const candidatos = await prisma.contato.findMany({
    where: { telefone: { contains: alvo.slice(-4) } },
    select: { id: true, clienteId: true, telefone: true, idioma: true, papel: true },
  });
  const iguais = candidatos.filter((c) => digitos(c.telefone) === alvo);
  if (iguais.length <= 1) return iguais[0] ?? null;
  // Mesmo telefone em mais de um cadastro (ex.: mãe e filha): a resposta é de quem recebeu a
  // última mensagem enviada pelo sistema.
  const ultima = await prisma.mensagemLog.findFirst({
    where: { contatoId: { in: iguais.map((c) => c.id) }, direcao: "saida", provedor: { not: null } },
    orderBy: { preparadoEm: "desc" },
    select: { contatoId: true },
  });
  return iguais.find((c) => c.id === ultima?.contatoId) ?? iguais.find((c) => c.papel === "principal") ?? iguais[0];
}

async function atualizarStatusEntrega(payload: Json, evento: string) {
  const id = str(payload.id);
  if (!id) return { ignorado: "sem id" };
  const log = await prisma.mensagemLog.findUnique({ where: { idExterno: id }, select: { id: true, statusMensagem: true } });
  if (!log) return { ignorado: "mensagem desconhecida" };
  const destino = obj((payload.to as unknown[] | undefined)?.[0]);
  const statusTelnyx = str(destino.status) ?? "";
  let novo: string | null = null;
  if (evento === "message.read" || statusTelnyx === "read") novo = "lida";
  else if (statusTelnyx === "delivered") novo = "entregue";
  else if (["delivery_failed", "sending_failed", "delivery_unconfirmed", "failed", "expired"].includes(statusTelnyx)) novo = "falhou";
  else if (evento === "message.sent" || statusTelnyx === "sent") novo = "enviada";

  const dados: Record<string, unknown> = { atualizadoEm: new Date() };
  const custo = obj(payload.cost);
  const valor = str(custo.amount) ?? (typeof custo.amount === "number" ? String(custo.amount) : undefined);
  if (valor && (str(custo.currency) ?? "USD") === "USD" && Number.isFinite(Number(valor))) dados.custoRealMicro = Math.round(Number(valor) * 1_000_000);
  if (novo === "falhou") {
    const erro = obj((payload.errors as unknown[] | undefined)?.[0]);
    dados.statusMensagem = "falhou";
    dados.erro = (str(erro.detail) ?? str(erro.title) ?? statusTelnyx).slice(0, 500);
  } else if (novo && (ORDEM_STATUS[novo] ?? 0) > (ORDEM_STATUS[log.statusMensagem] ?? 0)) {
    dados.statusMensagem = novo;
    if (novo === "entregue") dados.entregueEm = new Date();
    if (novo === "lida") dados.lidoEm = new Date();
  }
  await prisma.mensagemLog.update({ where: { id: log.id }, data: dados });
  return { atualizado: log.id, status: dados.statusMensagem ?? log.statusMensagem };
}

/** Próximo agendamento (hoje até depois de amanhã) que a resposta pode confirmar/cancelar. */
async function agendamentoAlvo(clienteId: string, agora: Date) {
  const hoje = hojeNoSalao(agora).data;
  return prisma.agendamento.findFirst({
    where: { clienteId, data: { gte: hoje, lte: somarDias(hoje, 2) }, status: { in: ["aguardando", "confirmado"] } },
    orderBy: [{ data: "asc" }, { inicioMin: "asc" }],
    select: { id: true, status: true },
  });
}

async function processarRecebida(payload: Json, agora: Date) {
  const idExterno = str(payload.id);
  const de = str(obj(payload.from).phone_number);
  if (!idExterno || !de) return { ignorado: "sem id ou remetente" };
  const contato = await contatoPorTelefone(de);
  if (!contato) return { ignorado: "número não cadastrado" };
  const canal = str(payload.type)?.toUpperCase() === "WHATSAPP" ? "whatsapp" : "sms";
  const { texto, botao } = conteudoRecebido(payload);

  const logId = await criarLogMensagem({
    clienteId: contato.clienteId,
    contatoId: contato.id,
    canal,
    idioma: contato.idioma,
    textoPreparado: (texto ?? botao ?? "(mensagem sem texto)").slice(0, 2000),
    statusMensagem: "recebida",
    tipo: "resposta",
    direcao: "entrada",
    provedor: "telnyx",
    idExterno,
    atualizadoEm: agora,
  });
  if (!logId) return { ignorado: "já processada" };

  const intencao = interpretarResposta(texto, botao);
  const config = await configMensageria();
  const numero = paraE164(contato.telefone);
  const podeAgir = config.modo === "producao" || (config.modo === "teste" && numero !== null && config.numerosTeste.includes(numero));
  if (!intencao || !podeAgir) return { registrado: logId, intencao, acao: podeAgir ? "nenhuma" : "modo não permite ações" };

  if (intencao === "descadastrar" || intencao === "reativar") {
    await prisma.contato.update({ where: { id: contato.id }, data: { descadastradoEm: intencao === "descadastrar" ? agora : null } });
    return { registrado: logId, intencao, acao: intencao === "descadastrar" ? "descadastrado" : "reativado" };
  }

  const alvo = await agendamentoAlvo(contato.clienteId, agora);
  if (!alvo) return { registrado: logId, intencao, acao: "nenhum agendamento próximo" };
  if (intencao === "confirmar") {
    if (alvo.status === "aguardando") await atualizarStatusAgendamento(alvo.id, "confirmado");
    return { registrado: logId, intencao, acao: "confirmado", agendamentoId: alvo.id };
  }
  await atualizarStatusAgendamento(alvo.id, "cancelado");
  return { registrado: logId, intencao, acao: "cancelado", agendamentoId: alvo.id };
}

export async function processarEventoTelnyx(evento: unknown, agora = new Date()) {
  const data = obj(obj(evento).data);
  const tipo = str(data.event_type) ?? "";
  const payload = obj(data.payload);
  if (tipo === "message.received") return processarRecebida(payload, agora);
  if (tipo === "message.sent" || tipo === "message.finalized" || tipo === "message.read") return atualizarStatusEntrega(payload, tipo);
  return { ignorado: `evento ${tipo || "desconhecido"}` };
}
