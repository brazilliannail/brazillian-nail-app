"use server";

import { revalidatePath } from "next/cache";
import { requireRosangela } from "@/lib/auth/authorization";
import { prisma } from "@/lib/db";
import { TIPOS_AUTOMACAO, type TipoAutomacao } from "@/lib/mensageria/automacoes";
import { registrarConsentimentoWhatsappEmMassa } from "@/lib/mensageria/consentimento";
import { paraE164 } from "@/lib/mensageria/provedor";

const MODOS = ["desligado", "teste", "producao"] as const;
type Modo = (typeof MODOS)[number];

export type ConfigMensageriaEntrada = {
  modo: Modo;
  limiteMensalUsd: number;
  alertaPercentual: number;
  numerosTeste: string[];
  /** Ligar em produção exige confirmação explícita. */
  confirmoProducao?: boolean;
};

export async function salvarConfigMensageriaAction(dados: ConfigMensageriaEntrada) {
  await requireRosangela();
  if (!MODOS.includes(dados.modo)) throw new Error("Modo inválido.");
  if (dados.modo === "producao" && !dados.confirmoProducao) {
    throw new Error("Para ligar em produção, confirme que as clientes podem receber mensagens reais.");
  }
  if (!Number.isFinite(dados.limiteMensalUsd) || dados.limiteMensalUsd < 0 || dados.limiteMensalUsd > 500) {
    throw new Error("Limite mensal deve ficar entre US$ 0 e US$ 500.");
  }
  if (!Number.isInteger(dados.alertaPercentual) || dados.alertaPercentual < 1 || dados.alertaPercentual > 100) {
    throw new Error("Alerta deve ficar entre 1% e 100%.");
  }
  const numeros = dados.numerosTeste.map((n) => n.trim()).filter(Boolean);
  const normalizados = numeros.map((n) => paraE164(n));
  if (normalizados.some((n) => !n)) throw new Error("Há número de teste inválido.");
  if (dados.modo === "teste" && normalizados.length === 0) throw new Error("No modo de teste, informe ao menos um número de teste.");
  await prisma.configuracao.update({
    where: { id: 1 },
    data: {
      mensageriaModo: dados.modo,
      mensageriaLimiteMensalCentavos: Math.round(dados.limiteMensalUsd * 100),
      mensageriaAlertaPercentual: dados.alertaPercentual,
      mensageriaNumerosTeste: JSON.stringify(normalizados),
    },
  });
  revalidatePath("/mensagens");
}

export async function salvarAutomacaoAction(tipo: TipoAutomacao, dados: { ativo: boolean; textoPt: string; textoEn: string }) {
  await requireRosangela();
  if (!TIPOS_AUTOMACAO.includes(tipo)) throw new Error("Automação inválida.");
  const textoPt = dados.textoPt.trim();
  const textoEn = dados.textoEn.trim();
  if (!textoPt || !textoEn || textoPt.length > 1000 || textoEn.length > 1000) {
    throw new Error("Os textos em português e inglês são obrigatórios (até 1000 caracteres).");
  }
  await prisma.automacaoMensagem.update({ where: { tipo }, data: { ativo: dados.ativo, textoPt, textoEn } });
  revalidatePath("/mensagens");
}

export async function registrarConsentimentoEmMassaAction(confirmacao: string) {
  await requireRosangela();
  if (confirmacao.trim().toUpperCase() !== "CONFIRMO") throw new Error('Digite CONFIRMO para registrar.');
  const total = await registrarConsentimentoWhatsappEmMassa("autorização informada no salão (registro em massa)");
  revalidatePath("/mensagens");
  return total;
}
