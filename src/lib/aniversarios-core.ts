import { prisma } from "@/lib/db";
import type { IdiomaContato } from "@/lib/clientes-mock";
import { whatsappHref } from "@/lib/mensagens";

/**
 * Aniversariantes (Fase 1 do plano de mensagens). Só leitura: nada aqui envia mensagem — o envio
 * de aniversário é manual pelo link `wa.me`, porque a Meta não entrega templates de marketing
 * para números dos EUA (+1). O ano de nascimento nunca é usado para calcular idade.
 */

const MS_DIA = 86_400_000;
const MAX_DIAS_PERIODO = 366;

function ehBissexto(ano: number) {
  return (ano % 4 === 0 && ano % 100 !== 0) || ano % 400 === 0;
}

function paraUtc(data: string) {
  const [a, m, d] = data.split("-").map(Number);
  return Date.UTC(a, m - 1, d);
}

function deUtc(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Data (AAAA-MM-DD) em que o aniversário cai num ano. 29/02 é comemorado em 28/02 nos anos
 * não bissextos, para a cliente não "sumir" da lista. */
export function dataDoAniversario(ano: number, mes: number, dia: number) {
  const diaReal = mes === 2 && dia === 29 && !ehBissexto(ano) ? 28 : dia;
  return `${ano}-${String(mes).padStart(2, "0")}-${String(diaReal).padStart(2, "0")}`;
}

/** Pares (mês, dia) cadastráveis que caem em cada data do período, já com a regra do 29/02. */
function diasDoPeriodo(inicio: string, fim: string) {
  const ini = paraUtc(inicio);
  const fi = paraUtc(fim);
  if (Number.isNaN(ini) || Number.isNaN(fi)) throw new Error("Datas inválidas. Use AAAA-MM-DD.");
  if (fi < ini) throw new Error("A data final não pode ser anterior à inicial.");
  if ((fi - ini) / MS_DIA + 1 > MAX_DIAS_PERIODO) throw new Error("Período máximo: 366 dias.");
  const dias: Array<{ data: string; mes: number; dia: number }> = [];
  for (let t = ini; t <= fi; t += MS_DIA) {
    const data = deUtc(t);
    const [ano, mes, dia] = data.split("-").map(Number);
    dias.push({ data, mes, dia });
    if (mes === 2 && dia === 28 && !ehBissexto(ano)) dias.push({ data, mes: 2, dia: 29 });
  }
  return dias;
}

export type Aniversariante = {
  id: string;
  nome: string;
  nomePreferencia: string | null;
  dia: number;
  mes: number;
  ano: number | null;
  data: string;
  telefone: string | null;
  idioma: IdiomaContato;
  canalPreferido: string;
};

export async function listarAniversariantes(dataInicio: string, dataFim = dataInicio, incluirInativas = false) {
  const dias = diasDoPeriodo(dataInicio, dataFim);
  const porChave = new Map<string, string>();
  for (const d of dias) {
    const chave = `${d.mes}-${d.dia}`;
    if (!porChave.has(chave)) porChave.set(chave, d.data);
  }
  const pares = [...porChave.keys()].map((k) => {
    const [mes, dia] = k.split("-").map(Number);
    return { aniversarioMes: mes, aniversarioDia: dia };
  });
  if (pares.length === 0) return [];

  const clientes = await prisma.cliente.findMany({
    where: { OR: pares, ...(incluirInativas ? {} : { status: "ativa" }) },
    select: {
      id: true,
      nome: true,
      nomePreferencia: true,
      aniversarioDia: true,
      aniversarioMes: true,
      aniversarioAno: true,
      contatos: { where: { papel: "principal" }, select: { telefone: true, idioma: true, canalPreferido: true } },
    },
  });

  const lista: Aniversariante[] = clientes.map((c) => {
    const contato = c.contatos[0];
    return {
      id: c.id,
      nome: c.nome,
      nomePreferencia: c.nomePreferencia,
      dia: c.aniversarioDia!,
      mes: c.aniversarioMes!,
      ano: c.aniversarioAno,
      data: porChave.get(`${c.aniversarioMes}-${c.aniversarioDia}`)!,
      telefone: contato?.telefone ?? null,
      idioma: (contato?.idioma ?? "pt") as IdiomaContato,
      canalPreferido: contato?.canalPreferido ?? "whatsapp",
    };
  });
  return lista.sort((a, b) => a.data.localeCompare(b.data) || a.nome.localeCompare(b.nome));
}

function textoAniversarioPt(nome: string) {
  return `Feliz aniversário, ${nome}! 🎉 Toda a equipe do Brazillian Nail deseja um dia lindo e um ano cheio de alegria. Um beijo!`;
}

function textoAniversarioEn(nome: string) {
  return `Happy birthday, ${nome}! 🎉 Everyone at Brazillian Nail wishes you a beautiful day and a year full of joy!`;
}

export function mensagemAniversario(idioma: IdiomaContato, nome: string) {
  if (idioma === "en") return textoAniversarioEn(nome);
  if (idioma === "bilingue") return `${textoAniversarioPt(nome)}\n\n${textoAniversarioEn(nome)}`;
  return textoAniversarioPt(nome);
}

/** Primeiro nome do apelido (ou do nome), para a mensagem soar pessoal. */
export function nomeParaMensagem(nome: string, nomePreferencia: string | null) {
  const base = (nomePreferencia || nome).trim();
  return base.split(/\s+/)[0] ?? base;
}

/** Monta o texto (ou usa o personalizado) e o link manual do WhatsApp. Não envia nada. */
export async function prepararMensagemAniversario(clienteId: string, mensagem?: string) {
  const cliente = await prisma.cliente.findUnique({
    where: { id: clienteId },
    select: {
      id: true,
      nome: true,
      nomePreferencia: true,
      aniversarioDia: true,
      aniversarioMes: true,
      contatos: { where: { papel: "principal" }, select: { telefone: true, idioma: true } },
    },
  });
  if (!cliente) throw new Error("Cliente não encontrada. Use buscar_cliente para obter o id.");
  const contato = cliente.contatos[0];
  const idioma = (contato?.idioma ?? "pt") as IdiomaContato;
  const texto = mensagem?.trim() || mensagemAniversario(idioma, nomeParaMensagem(cliente.nome, cliente.nomePreferencia));
  const link = contato?.telefone ? whatsappHref(contato.telefone, texto) : "";
  return {
    clienteId: cliente.id,
    nome: cliente.nome,
    aniversario: cliente.aniversarioDia && cliente.aniversarioMes ? `${String(cliente.aniversarioDia).padStart(2, "0")}/${String(cliente.aniversarioMes).padStart(2, "0")}` : null,
    idioma,
    telefone: contato?.telefone ?? null,
    mensagem: texto,
    linkWhatsapp: link || null,
    aviso: link ? "Envio manual: abra o link e toque em enviar." : "Cliente sem telefone válido cadastrado.",
  };
}
