"use server";

import { revalidatePath } from "next/cache";
import { requireRosangela } from "@/lib/auth/authorization";
import {
  createAtendimento as createAtendimentoCore,
  iniciarAtendimentoDoAgendamento as iniciarAtendimentoDoAgendamentoCore,
  updateAtendimento as updateAtendimentoCore,
  concluirAtendimento as concluirAtendimentoCore,
  cancelarAtendimento as cancelarAtendimentoCore,
  estornarAtendimento as estornarAtendimentoCore,
  registrarPagamentoAdicional as registrarPagamentoAdicionalCore,
  corrigirLancamento as corrigirLancamentoCore,
  corrigirLancamentos as corrigirLancamentosCore,
} from "@/lib/atendimentos-core";
import type {
  AtendimentoComAgenda,
  ConcluirDados,
  CorrigirLancamentoDados,
  CorrigirLancamentoResultado,
  IniciarAtendimentoResultado,
  NovoLancamentoCaixa,
  RegistrarPagamentoAdicionalDados,
} from "@/lib/atendimentos-core";
import type { Atendimento } from "@/lib/atendimentos-mock";

export type {
  IniciarAtendimentoResultado,
  AtendimentoComAgenda,
  RegistrarPagamentoAdicionalDados,
  CorrigirLancamentoDados,
  NovoLancamentoCaixa,
  CorrigirLancamentoResultado,
};

/** Server Actions de Atendimentos: autorizam a sessão e delegam para `atendimentos-core.ts`. */

export async function createAtendimentoAction(dados: Omit<Atendimento, "id">): Promise<Atendimento> {
  await requireRosangela();
  const resultado = await createAtendimentoCore(dados);
  revalidatePath("/", "layout");
  return resultado;
}

export async function iniciarAtendimentoDoAgendamentoAction(
  agendamentoId: string,
): Promise<IniciarAtendimentoResultado> {
  await requireRosangela();
  const resultado = await iniciarAtendimentoDoAgendamentoCore(agendamentoId);
  revalidatePath("/", "layout");
  return resultado;
}

export async function updateAtendimentoAction(atendimento: Atendimento): Promise<Atendimento> {
  await requireRosangela();
  const resultado = await updateAtendimentoCore(atendimento);
  revalidatePath("/", "layout");
  return resultado;
}

export async function concluirAtendimentoAction(id: string, dados: ConcluirDados): Promise<AtendimentoComAgenda> {
  await requireRosangela();
  const resultado = await concluirAtendimentoCore(id, dados);
  revalidatePath("/", "layout");
  return resultado;
}

export async function cancelarAtendimentoAction(id: string): Promise<AtendimentoComAgenda> {
  await requireRosangela();
  const resultado = await cancelarAtendimentoCore(id);
  revalidatePath("/", "layout");
  return resultado;
}

export async function estornarAtendimentoAction(id: string): Promise<Atendimento> {
  await requireRosangela();
  const resultado = await estornarAtendimentoCore(id);
  revalidatePath("/", "layout");
  return resultado;
}

export async function registrarPagamentoAdicionalAction(
  atendimentoId: string,
  dados: RegistrarPagamentoAdicionalDados,
): Promise<Atendimento> {
  await requireRosangela();
  const resultado = await registrarPagamentoAdicionalCore(atendimentoId, dados);
  revalidatePath("/", "layout");
  return resultado;
}

export async function corrigirLancamentoAction(
  pagamentoId: string,
  dadosCorretos: CorrigirLancamentoDados,
): Promise<CorrigirLancamentoResultado> {
  await requireRosangela();
  const resultado = await corrigirLancamentoCore(pagamentoId, dadosCorretos);
  revalidatePath("/", "layout");
  return resultado;
}

export async function corrigirLancamentosAction(
  correcoes: { pagamentoId: string; dados: CorrigirLancamentoDados }[],
): Promise<CorrigirLancamentoResultado[]> {
  await requireRosangela();
  const resultado = await corrigirLancamentosCore(correcoes);
  revalidatePath("/", "layout");
  return resultado;
}
