import { prisma } from "@/lib/db";
import { mapDespesaRow, nextDespesaId, proximosLancamentoDespesaIds } from "@/lib/despesas-repo";
import {
  CATEGORIAS_DESPESA,
  dataISOValida,
  dolaresParaCentavos,
  type CategoriaDespesa,
  type Despesa,
} from "@/lib/despesas-mock";

/**
 * Regras de criação de despesa sem autorização própria. Fica fora de `despesas-actions.ts` de
 * propósito: tudo que um arquivo "use server" exporta vira Server Action chamável pelo navegador,
 * então este módulo só pode ser usado por quem já autorizou o acesso (a Server Action, com
 * `requireRosangela()`, ou o MCP, com token OAuth válido).
 */

export const FORMAS_PAGAMENTO_VALIDAS = ["dinheiro", "cartaoCredito", "cartaoDebito", "zelle", "venmo", "cashApp", "cheque", "outra"];

export function competenciaDe(vencimentoISO: string) {
  return vencimentoISO.slice(0, 7);
}

export function validarCamposComuns(dados: { descricao: string; categoria: CategoriaDespesa; data: string }) {
  if (dados.descricao.trim().length === 0) throw new Error("Descrição é obrigatória.");
  if (!CATEGORIAS_DESPESA.includes(dados.categoria)) throw new Error("Categoria inválida.");
  if (!dataISOValida(dados.data)) throw new Error("Data inválida.");
}

export function validarValorDolares(valor: number, campo = "Valor") {
  if (!Number.isFinite(valor) || valor <= 0) throw new Error(`${campo} deve ser maior que zero.`);
}

export type NovaDespesaAvulsa = {
  descricao: string;
  categoria: CategoriaDespesa;
  valorTotal: number;
  data: string;
  observacoesPt?: string;
  observacoesEn?: string;
};

export type PagamentoImediato = { dataPagamento: string; formaPagamento?: string | null };

/** Compra avulsa: um único lançamento, vencendo na própria data da despesa. Com `pagamento`, o
 * lançamento já nasce `pago` (compra com recibo em mãos), na mesma transação. */
export async function criarDespesaAvulsa(dados: NovaDespesaAvulsa, pagamento?: PagamentoImediato): Promise<Despesa> {
  validarCamposComuns(dados);
  validarValorDolares(dados.valorTotal);
  if (pagamento) {
    if (!dataISOValida(pagamento.dataPagamento)) throw new Error("Data de pagamento inválida.");
    if (pagamento.formaPagamento && !FORMAS_PAGAMENTO_VALIDAS.includes(pagamento.formaPagamento)) {
      throw new Error("Forma de pagamento inválida.");
    }
  }

  const valorTotalCentavos = dolaresParaCentavos(dados.valorTotal);

  const row = await prisma.$transaction(async (tx) => {
    const { id, numeroSequencial } = await nextDespesaId(tx);
    const despesa = await tx.despesa.create({
      data: {
        id,
        numeroSequencial,
        descricao: dados.descricao.trim(),
        categoria: dados.categoria,
        tipo: "avulsa",
        valorTotalCentavos,
        data: dados.data,
        observacoesPt: dados.observacoesPt ?? "",
        observacoesEn: dados.observacoesEn ?? "",
      },
    });

    const [lancamentoId] = await proximosLancamentoDespesaIds(tx, 1);
    await tx.lancamentoDespesa.create({
      data: {
        id: lancamentoId.id,
        numeroSequencial: lancamentoId.numeroSequencial,
        despesaId: id,
        competencia: competenciaDe(dados.data),
        vencimento: dados.data,
        valorCentavos: valorTotalCentavos,
        ...(pagamento && {
          status: "pago",
          dataPagamento: pagamento.dataPagamento,
          formaPagamento: pagamento.formaPagamento ?? null,
        }),
      },
    });

    return despesa;
  });

  return mapDespesaRow(row);
}
