"use server";

import { revalidatePath } from "next/cache";
import type { Cliente, ReengajamentoStatus } from "@/lib/clientes-mock";
import { requireRosangela } from "@/lib/auth/authorization";
import {
  alternarStatusCliente,
  atualizarCliente,
  atualizarReengajamentoCliente,
  criarCliente,
} from "@/lib/clientes-core";

/** Server Actions de Clientes: autorizam a sessão e delegam as regras para `clientes-core.ts`. */

export async function createClienteAction(dados: Omit<Cliente, "id">): Promise<Cliente> {
  await requireRosangela();
  const resultado = await criarCliente(dados);
  revalidatePath("/", "layout");
  return resultado;
}

export async function updateClienteAction(cliente: Cliente): Promise<Cliente> {
  await requireRosangela();
  const resultado = await atualizarCliente(cliente);
  revalidatePath("/", "layout");
  return resultado;
}

export async function toggleStatusClienteAction(id: string): Promise<Cliente> {
  await requireRosangela();
  const resultado = await alternarStatusCliente(id);
  revalidatePath("/", "layout");
  return resultado;
}

export async function updateReengajamentoClienteAction(
  id: string,
  dados: { status: Exclude<ReengajamentoStatus, "nenhum">; adiadoAte?: string | null; observacao?: string | null },
): Promise<Cliente> {
  await requireRosangela();
  const resultado = await atualizarReengajamentoCliente(id, dados);
  revalidatePath("/", "layout");
  return resultado;
}
