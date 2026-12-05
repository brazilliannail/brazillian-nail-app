import { revalidatePath } from "next/cache";
import { z } from "zod";
import { formatMinutesAsTime } from "@/lib/date";
import { prisma } from "@/lib/db";

/** Utilitários compartilhados pelas ferramentas do MCP (/api/mcp). */

export const dataLocal = z.iso.date().describe("Data no fuso do salão (America/New_York), em AAAA-MM-DD.");
export const leitura = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

export function resultado(dados: object) {
  return { content: [{ type: "text" as const, text: JSON.stringify(dados) }], structuredContent: dados as Record<string, unknown> };
}

export const horario = z
  .string()
  .regex(/^([01]?\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24h), ex.: 14:30.")
  .describe("Horário de 24h, HH:MM. Ex.: 14:30 para 2:30 PM.");

export function minutos(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function invalidarCache() {
  try {
    revalidatePath("/", "layout");
  } catch {
    // Fora do runtime do Next (ex.: testes) não há cache para invalidar.
  }
}

export async function resumoAgendamento(id: string) {
  const a = await prisma.agendamento.findUniqueOrThrow({
    where: { id },
    select: {
      id: true, data: true, inicioMin: true, fimMin: true, status: true, valorEstimado: true,
      cliente: { select: { nome: true, nomePreferencia: true } },
      servico: { select: { nomePt: true } },
    },
  });
  return {
    id: a.id,
    data: a.data,
    inicio: formatMinutesAsTime(a.inicioMin),
    fim: formatMinutesAsTime(a.fimMin),
    status: a.status,
    cliente: a.cliente.nomePreferencia || a.cliente.nome,
    servico: a.servico?.nomePt ?? null,
    valorEstimado: a.valorEstimado,
  };
}

export const escrita = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

export function erro(e: unknown) {
  const mensagem = e instanceof Error ? e.message : "Erro inesperado ao consultar o Brazillian Nail.";
  return { content: [{ type: "text" as const, text: mensagem }], isError: true };
}

export async function executar(fn: () => Promise<object>) {
  try {
    return resultado(await fn());
  } catch (e) {
    return erro(e);
  }
}

