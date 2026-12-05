import { FUSO_SALAO } from "@/lib/mcp-consultas";

const formatoPartes = new Intl.DateTimeFormat("en-US", {
  timeZone: FUSO_SALAO,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function partesNoSalao(instante: Date) {
  const p = Object.fromEntries(formatoPartes.formatToParts(instante).map((x) => [x.type, x.value]));
  return { ano: Number(p.year), mes: Number(p.month), dia: Number(p.day), hora: Number(p.hour), minuto: Number(p.minute), segundo: Number(p.second) };
}

/** Diferença (ms) entre o relógio do salão e o UTC naquele instante. */
function deslocamentoMs(instante: Date) {
  const p = partesNoSalao(instante);
  const comoUtc = Date.UTC(p.ano, p.mes - 1, p.dia, p.hora, p.minuto, p.segundo);
  return comoUtc - Math.floor(instante.getTime() / 1000) * 1000;
}

/** Instante (UTC) da meia-noite de uma data AAAA-MM-DD no fuso do salão. */
export function meiaNoiteNoSalao(data: string) {
  const [a, m, d] = data.split("-").map(Number);
  const palpite = new Date(Date.UTC(a, m - 1, d));
  const primeiro = new Date(palpite.getTime() - deslocamentoMs(palpite));
  return new Date(palpite.getTime() - deslocamentoMs(primeiro));
}

/** Mês (AAAA-MM) corrente no fuso do salão. */
export function mesNoSalao(agora = new Date()) {
  const p = partesNoSalao(agora);
  return `${p.ano}-${String(p.mes).padStart(2, "0")}`;
}

/** Intervalo [início, fim) de um mês AAAA-MM no fuso do salão. */
export function intervaloDoMes(mes: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw new Error("Mês inválido. Use AAAA-MM.");
  const [a, m] = mes.split("-").map(Number);
  const proximo = m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, "0")}`;
  return { inicio: meiaNoiteNoSalao(`${mes}-01`), fim: meiaNoiteNoSalao(`${proximo}-01`) };
}

/** Soma dias a uma data AAAA-MM-DD (calendário puro, sem fuso). */
export function somarDias(data: string, dias: number) {
  const [a, m, d] = data.split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10);
}
