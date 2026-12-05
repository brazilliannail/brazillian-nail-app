import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { consultarAgendaDoDia, consultarHorariosLivres } from "@/lib/agenda-consultas";
import { formatMinutesAsTime } from "@/lib/date";
import { criarDespesaAvulsa, FORMAS_PAGAMENTO_VALIDAS } from "@/lib/despesas-core";
import { CATEGORIAS_DESPESA, type CategoriaDespesa } from "@/lib/despesas-mock";
import { buscarClientes, despesasDoPeriodo, FUSO_SALAO, hojeNoSalao, relatorioDoPeriodo, valoresPendentes } from "@/lib/mcp-consultas";
import {
  cabecalhosCors,
  getChaveMcp,
  origemPublica,
  respostaNaoAutorizado,
  respostaNaoConfigurado,
  validarAccessToken,
} from "@/lib/mcp-oauth";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const dataLocal = z.iso.date().describe("Data no fuso do salão (America/New_York), em AAAA-MM-DD.");
const leitura = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

function resultado(dados: object) {
  return { content: [{ type: "text" as const, text: JSON.stringify(dados) }], structuredContent: dados as Record<string, unknown> };
}

function erro(e: unknown) {
  const mensagem = e instanceof Error ? e.message : "Erro inesperado ao consultar o Brazillian Nail.";
  return { content: [{ type: "text" as const, text: mensagem }], isError: true };
}

async function executar(fn: () => Promise<object>) {
  try {
    return resultado(await fn());
  } catch (e) {
    return erro(e);
  }
}

function criarServidor() {
  const hoje = hojeNoSalao();
  const server = new McpServer(
    { name: "brazillian-nail", title: "Brazillian Nail", version: "1.0.0" },
    {
      instructions:
        `Sistema de gestão do salão Brazillian Nail. Hoje é ${hoje.diaDaSemana}, ${hoje.data} (fuso ${FUSO_SALAO}). ` +
        "Converta 'hoje', 'amanhã', 'esta semana' etc. para datas AAAA-MM-DD nesse fuso (semana de segunda a domingo). " +
        "Valores em dólar (USD). Responda em português, de forma curta, boa para ser lida em voz alta. " +
        "Antes de registrar uma despesa, confirme com a usuária descrição, valor, data e categoria.",
    },
  );

  server.registerTool(
    "consultar_agenda_do_dia",
    {
      title: "Consultar agenda do dia",
      description: "Lista os agendamentos (não cancelados) de uma data, com cliente, serviço, horário e status. Filtro opcional pelo nome da cliente.",
      inputSchema: { data: dataLocal, nomeCliente: z.string().trim().min(1).max(120).optional() },
      annotations: leitura,
    },
    ({ data, nomeCliente }) =>
      executar(async () => {
        const agendamentos = (await consultarAgendaDoDia(data, nomeCliente)).map((item) => ({
          id: item.id,
          cliente: item.cliente.nomePreferencia || item.cliente.nome,
          servico: item.servico?.nomePt ?? null,
          status: item.status,
          inicio: formatMinutesAsTime(item.inicioMin),
          fim: formatMinutesAsTime(item.fimMin),
        }));
        return { data, total: agendamentos.length, agendamentos, fuso: FUSO_SALAO };
      }),
  );

  server.registerTool(
    "listar_horarios_livres",
    {
      title: "Listar horários livres",
      description: "Mostra os horários livres numa data para um serviço de determinada duração (minutos). Sem duração, usa a duração padrão do salão.",
      inputSchema: { data: dataLocal, duracaoMin: z.number().int().min(1).max(1440).optional() },
      annotations: leitura,
    },
    ({ data, duracaoMin }) =>
      executar(async () => {
        const r = await consultarHorariosLivres(data, duracaoMin);
        const horarios = r.horarios.map(({ inicioMin, fimMin }) => ({ inicio: formatMinutesAsTime(inicioMin), fim: formatMinutesAsTime(fimMin) }));
        return { ...r, horarios, fuso: FUSO_SALAO };
      }),
  );

  server.registerTool(
    "relatorio_do_periodo",
    {
      title: "Relatório do período",
      description:
        "Relatório de um período (ex.: semana ou mês): atendimentos realizados com cliente e serviços, total recebido, faturado, gorjetas, descontos, valores pendentes, clientes novas/recorrentes, cancelamentos, faltas, despesas pagas/previstas e saldo de caixa.",
      inputSchema: { dataInicio: dataLocal, dataFim: dataLocal },
      annotations: leitura,
    },
    ({ dataInicio, dataFim }) => executar(() => relatorioDoPeriodo(dataInicio, dataFim)),
  );

  server.registerTool(
    "listar_valores_pendentes",
    {
      title: "Listar valores pendentes",
      description: "Lista os atendimentos já finalizados que ainda têm saldo a receber, com cliente e valor.",
      inputSchema: {},
      annotations: leitura,
    },
    () => executar(() => valoresPendentes()),
  );

  server.registerTool(
    "buscar_cliente",
    {
      title: "Buscar cliente",
      description: "Procura clientes pelo nome e devolve telefones de contato e os próximos agendamentos.",
      inputSchema: { nome: z.string().trim().min(1).max(120) },
      annotations: leitura,
    },
    ({ nome }) =>
      executar(async () => {
        const clientes = (await buscarClientes(nome)).map((c) => ({
          id: c.id,
          nome: c.nome,
          nomePreferencia: c.nomePreferencia,
          contatos: c.contatos,
          proximosAgendamentos: c.agendamentos.map((a) => ({
            data: a.data,
            inicio: formatMinutesAsTime(a.inicioMin),
            servico: a.servico?.nomePt ?? null,
            status: a.status,
          })),
        }));
        return { total: clientes.length, clientes };
      }),
  );

  server.registerTool(
    "listar_despesas",
    {
      title: "Listar despesas",
      description: "Lista as despesas do salão com vencimento ou pagamento no período, com totais pago e pendente.",
      inputSchema: { dataInicio: dataLocal, dataFim: dataLocal },
      annotations: leitura,
    },
    ({ dataInicio, dataFim }) => executar(() => despesasDoPeriodo(dataInicio, dataFim)),
  );

  server.registerTool(
    "registrar_despesa",
    {
      title: "Registrar despesa",
      description:
        "Lança uma compra/despesa avulsa do salão (ex.: recibo da Amazon). Por padrão já registra como paga na data da compra. " +
        "Categorias: aluguel, contasFixas, comprasEquipamentos (materiais, produtos, equipamentos), servicosProfissionais, marketing, outros. " +
        "Confirme os dados com a usuária antes de chamar.",
      inputSchema: {
        descricao: z.string().trim().min(1).max(200).describe("O que foi comprado e onde. Ex.: 'Esmaltes e lixas - Amazon'."),
        valor: z.number().positive().max(100000).describe("Valor total em dólares, ex.: 45.90."),
        data: dataLocal.describe("Data da compra, AAAA-MM-DD."),
        categoria: z.enum(CATEGORIAS_DESPESA as [CategoriaDespesa, ...CategoriaDespesa[]]),
        jaPaga: z.boolean().default(true).describe("false se a compra ainda vai ser paga."),
        formaPagamento: z.enum(FORMAS_PAGAMENTO_VALIDAS as [string, ...string[]]).optional(),
        observacoes: z.string().max(1000).optional().describe("Ex.: número do pedido."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ descricao, valor, data, categoria, jaPaga, formaPagamento, observacoes }) =>
      executar(async () => {
        const despesa = await criarDespesaAvulsa(
          { descricao, categoria, valorTotal: valor, data, observacoesPt: observacoes ?? "" },
          jaPaga ? { dataPagamento: data, formaPagamento: formaPagamento ?? null } : undefined,
        );
        try {
          revalidatePath("/despesas");
          revalidatePath("/financeiro");
        } catch {
          // Fora do runtime do Next (ex.: testes) não há cache para invalidar.
        }
        return { registrada: true, id: despesa.id, descricao: despesa.descricao, valor, data, categoria, status: jaPaga ? "pago" : "pendente" };
      }),
  );

  return server;
}

export async function POST(request: Request) {
  const chave = getChaveMcp();
  if (!chave) return respostaNaoConfigurado();
  const origem = origemPublica(request);
  if (!(await validarAccessToken(chave, origem, request))) return respostaNaoAutorizado(origem);

  // Sem estado: cada requisição cria servidor e transporte novos (adequado a funções serverless).
  const server = criarServidor();
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    for (const [k, v] of Object.entries(cabecalhosCors)) headers.set(k, v);
    const body = await response.text();
    return new Response(body, { status: response.status, headers });
  } finally {
    await server.close();
  }
}

/** Sem sessão nem fluxo SSE: GET/DELETE não se aplicam. Sem token, devolve 401 para iniciar o OAuth. */
async function semFluxo(request: Request) {
  const chave = getChaveMcp();
  if (!chave) return respostaNaoConfigurado();
  const origem = origemPublica(request);
  if (!(await validarAccessToken(chave, origem, request))) return respostaNaoAutorizado(origem);
  return new Response(null, { status: 405, headers: { ...cabecalhosCors, Allow: "POST" } });
}

export const GET = semFluxo;
export const DELETE = semFluxo;

export function OPTIONS() {
  return new Response(null, { status: 204, headers: cabecalhosCors });
}
