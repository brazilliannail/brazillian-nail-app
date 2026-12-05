"use server";

import { revalidatePath } from "next/cache";
import type { AgendaAppointment } from "@/lib/agenda-mock";
import type { StatusKey } from "@/lib/mock-data";
import { requireRosangela } from "@/lib/auth/authorization";
import {
  atualizarAgendamento,
  atualizarStatusAgendamento,
  criarAgendamento,
  reagendarAgendamento,
} from "@/lib/agenda-core";

/** Server Actions da Agenda: autorizam a sessão e delegam as regras para `agenda-core.ts`. */

export async function createAgendamentoAction(dados: Omit<AgendaAppointment, "id">): Promise<AgendaAppointment> {
  await requireRosangela();
  const resultado = await criarAgendamento(dados);
  revalidatePath("/", "layout");
  return resultado;
}

export async function updateAgendamentoAction(agendamento: AgendaAppointment): Promise<AgendaAppointment> {
  await requireRosangela();
  const resultado = await atualizarAgendamento(agendamento);
  revalidatePath("/", "layout");
  return resultado;
}

export async function updateStatusAgendamentoAction(id: string, status: StatusKey): Promise<AgendaAppointment> {
  await requireRosangela();
  const resultado = await atualizarStatusAgendamento(id, status);
  revalidatePath("/", "layout");
  return resultado;
}

export async function reagendarAgendamentoAction(
  id: string,
  novaData: string,
  novoInicioMin: number,
  novoFimMin: number,
): Promise<AgendaAppointment> {
  await requireRosangela();
  const resultado = await reagendarAgendamento(id, novaData, novoInicioMin, novoFimMin);
  revalidatePath("/", "layout");
  return resultado;
}
