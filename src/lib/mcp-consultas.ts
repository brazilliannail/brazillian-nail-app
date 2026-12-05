import { getAgendamentos } from "@/lib/agenda-repo";
import { getAtendimentos } from "@/lib/atendimentos-repo";
import { saldoPendente, somaServicos } from "@/lib/atendimentos-mock";
import { STATUS_ATENDIMENTO_COM_SALDO_ABERTO } from "@/lib/pagamentos-repo";
import { formatDateISO, parseDateISO, parseDateMMDDYYYY } from "@/lib/date";
import { prisma } from "@/lib/db";
import { centavosParaDolares } from "@/lib/despesas-mock";
import { getLancamentosDespesa } from "@/lib/despesas-repo";
import { getLancamentosCaixa } from "@/lib/financeiro-repo";
import { calcularAgregadoDespesas, calcularRelatorioAtendimentos, calcularSaldoOperacional } from "@/lib/financeiro-service";

/** Consultas usadas pelo MCP. O chamador (rota /api/mcp) já validou o token antes de chamar. */

export const FUSO_SALAO = "America/New_York";
const MAX_DIAS_PERIODO = 400;

const formatoDataSalao = new Intl.DateTimeFormat("en-CA", { timeZone: FUSO_SALAO, year: "numeric", month: "2-digit", day: "2-digit" });
const formatoDiaSemana = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO_SALAO, weekday: "long" });

export function hojeNoSalao(agora = new Date()) {
  return { data: formatoDataSalao.format(agora), diaDaSemana: formatoDiaSemana.format(agora) };
}

function validarPeriodo(dataInicio: string, dataFim: string) {
  for (const d of [dataInicio, dataFim]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || formatDateISO(parseDateISO(d)) !== d) {
      throw new Error("Informe datas válidas no formato AAAA-MM-DD.");
    }
  }
  if (dataFim < dataInicio) throw new Error("A data final deve ser igual ou posterior à inicial.");
  const dias = (parseDateISO(dataFim).getTime() - parseDateISO(dataInicio).getTime()) / 86_400_000;
  if (dias > MAX_DIAS_PERIODO) throw new Error(`Use um período de no máximo ${MAX_DIAS_PERIODO} dias.`);
  return { start: parseDateISO(dataInicio), end: parseDateISO(dataFim) };
}

async function nomesClientes() {
  const clientes = await prisma.cliente.findMany({ select: { id: true, nome: true, nomePreferencia: true } });
  return new Map(clientes.map((c) => [c.id, c.nomePreferencia || c.nome]));
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** Relatório do período: atendimentos, recebimentos, pendências, despesas e saldo de caixa. */
export async function relatorioDoPeriodo(dataInicio: string, dataFim: string) {
  const range = validarPeriodo(dataInicio, dataFim);
  const [atendimentos, agendamentos, caixa, lancamentosDespesa, nomes] = await Promise.all([
    getAtendimentos(),
    getAgendamentos(),
    getLancamentosCaixa(),
    getLancamentosDespesa(),
    nomesClientes(),
  ]);

  const indicadores = calcularRelatorioAtendimentos(atendimentos, agendamentos, caixa, range);
  const despesas = calcularAgregadoDespesas(lancamentosDespesa, range);
  const saldo = calcularSaldoOperacional(indicadores.totalRecebido, despesas.totalPago);

  const atendimentosDoPeriodo = atendimentos
    .filter((a) => {
      const d = parseDateMMDDYYYY(a.data);
      return d >= range.start && d <= range.end;
    })
    .sort((a, b) => parseDateMMDDYYYY(a.data).getTime() - parseDateMMDDYYYY(b.data).getTime() || a.horarioInicio.localeCompare(b.horarioInicio))
    .map((a) => ({
      id: a.id,
      data: formatDateISO(parseDateMMDDYYYY(a.data)),
      horario: a.horarioInicio,
      cliente: nomes.get(a.clienteId) ?? a.clienteId,
      servicos: a.servicos.map((s) => s.nomePt),
      valorServicos: round2(somaServicos(a.servicos)),
      desconto: a.desconto,
      gorjeta: a.gorjeta,
      valorRecebido: a.valorRecebido,
      saldoPendente: STATUS_ATENDIMENTO_COM_SALDO_ABERTO.has(a.status) ? round2(saldoPendente(a)) : 0,
      status: a.status,
    }));

  return {
    periodo: { dataInicio, dataFim },
    moeda: "USD",
    indicadores,
    despesas,
    saldoOperacional: saldo,
    atendimentos: atendimentosDoPeriodo,
    observacao:
      "totalRecebido é o dinheiro de serviços que entrou no caixa no período (sem gorjetas). valorServicos é o faturado pelos atendimentos. saldoOperacional = totalRecebido − despesas pagas; não é lucro contábil.",
  };
}

/** Lançamentos de despesa cujo vencimento ou pagamento cai no período. */
export async function despesasDoPeriodo(dataInicio: string, dataFim: string) {
  validarPeriodo(dataInicio, dataFim);
  const rows = await prisma.lancamentoDespesa.findMany({
    where: {
      OR: [
        { vencimento: { gte: dataInicio, lte: dataFim } },
        { dataPagamento: { gte: dataInicio, lte: dataFim } },
      ],
    },
    include: { despesa: { select: { descricao: true, categoria: true, tipo: true } } },
    orderBy: [{ vencimento: "asc" }, { id: "asc" }],
  });
  const itens = rows.map((r) => ({
    id: r.id,
    despesaId: r.despesaId,
    descricao: r.despesa.descricao,
    categoria: r.despesa.categoria,
    tipo: r.despesa.tipo,
    vencimento: r.vencimento,
    valor: centavosParaDolares(r.valorCentavos),
    status: r.status,
    dataPagamento: r.dataPagamento,
    formaPagamento: r.formaPagamento,
    parcela: r.numeroParcela ? `${r.numeroParcela}/${r.totalParcelas}` : null,
  }));
  const total = (status: string) => round2(itens.filter((i) => i.status === status).reduce((t, i) => t + i.valor, 0));
  return { periodo: { dataInicio, dataFim }, moeda: "USD", totalPago: total("pago"), totalPendente: total("pendente"), despesas: itens };
}

/** Atendimentos finalizados com saldo em aberto (clientes que ainda devem). */
export async function valoresPendentes() {
  const [atendimentos, nomes] = await Promise.all([getAtendimentos(), nomesClientes()]);
  const itens = atendimentos
    .filter((a) => STATUS_ATENDIMENTO_COM_SALDO_ABERTO.has(a.status) && saldoPendente(a) > 0)
    .map((a) => ({
      atendimentoId: a.id,
      data: formatDateISO(parseDateMMDDYYYY(a.data)),
      cliente: nomes.get(a.clienteId) ?? a.clienteId,
      servicos: a.servicos.map((s) => s.nomePt),
      saldoPendente: round2(saldoPendente(a)),
    }));
  return { moeda: "USD", total: round2(itens.reduce((t, i) => t + i.saldoPendente, 0)), pendencias: itens };
}

/** Busca clientes pelo nome, com contato principal e próximos agendamentos. */
export async function buscarClientes(nome: string, hoje = hojeNoSalao().data) {
  const termo = nome.trim();
  if (!termo) throw new Error("Informe o nome da cliente.");
  const clientes = await prisma.cliente.findMany({
    where: {
      OR: [
        { nome: { contains: termo, mode: "insensitive" } },
        { nomePreferencia: { contains: termo, mode: "insensitive" } },
      ],
    },
    take: 10,
    orderBy: { nome: "asc" },
    select: {
      id: true,
      nome: true,
      nomePreferencia: true,
      status: true,
      aniversarioDia: true,
      aniversarioMes: true,
      aniversarioAno: true,
      contatos: {
        select: {
          papel: true,
          nomeContato: true,
          telefone: true,
          idioma: true,
          canalPreferido: true,
          receberLembretes: true,
          consentimentoWhatsapp: true,
          consentimentoSms: true,
          descadastradoEm: true,
        },
      },
      agendamentos: {
        where: { data: { gte: hoje }, status: { not: "cancelado" } },
        orderBy: [{ data: "asc" }, { inicioMin: "asc" }],
        take: 3,
        select: { data: true, inicioMin: true, status: true, servico: { select: { nomePt: true } } },
      },
    },
  });
  return clientes;
}
