import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { consultarAgendaDoDia, consultarHorariosLivres } from "@/lib/agenda-consultas";
import { atualizarStatusAgendamento, criarAgendamento, reagendarAgendamento } from "@/lib/agenda-core";
import { criarCliente } from "@/lib/clientes-core";
import { formatMinutesAsTime, isoToMMDDYYYY } from "@/lib/date";
import { registrarFerramentasGestao } from "@/lib/mcp-gestao";
import { registrarFerramentasMensagens } from "@/lib/mcp-mensagens";
import { registrarConsentimento } from "@/lib/mensageria/consentimento";
import { dataLocal, escrita, executar, horario, invalidarCache, leitura, minutos, resumoAgendamento } from "@/lib/mcp-util";
import { prisma } from "@/lib/db";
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

function criarServidor() {
  const hoje = hojeNoSalao();
  const server = new McpServer(
    { name: "brazillian-nail", title: "Brazillian Nail", version: "1.0.0" },
    {
      instructions:
        `Sistema de gestão do salão Brazillian Nail. Hoje é ${hoje.diaDaSemana}, ${hoje.data} (fuso ${FUSO_SALAO}). ` +
        "Converta 'hoje', 'amanhã', 'esta semana' etc. para datas AAAA-MM-DD nesse fuso (semana de segunda a domingo). " +
        "Valores em dólar (USD). Responda em português, de forma curta, boa para ser lida em voz alta. " +
        "Antes de qualquer ação que grava dados (cliente, agendamento, status, despesa), confirme os detalhes com a usuária. " +
        "Para agendar, use buscar_cliente e listar_servicos para obter os ids; se a cliente não existir, ofereça cadastrar. " +
        "Para confirmar, cancelar, remarcar, editar ou concluir, use consultar_agenda_do_dia para achar o id do agendamento. " +
        "Nunca exclua clientes: use alterar_status_cliente para desativar, só depois da confirmação explícita da usuária. " +
        "Mensagens: aniversário é sempre manual (preparar_mensagem_aniversario devolve o link do WhatsApp); " +
        "para enviar lembrete ou mensagem, confirme antes com a usuária; se o envio automático estiver desligado, ofereça o link manual.",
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
          status: c.status,
          aniversario:
            c.aniversarioDia && c.aniversarioMes
              ? { dia: c.aniversarioDia, mes: c.aniversarioMes, ano: c.aniversarioAno }
              : null,
          contatos: c.contatos.map(({ descadastradoEm, ...contato }) => ({ ...contato, descadastrado: Boolean(descadastradoEm) })),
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
      annotations: escrita,
    },
    ({ descricao, valor, data, categoria, jaPaga, formaPagamento, observacoes }) =>
      executar(async () => {
        const despesa = await criarDespesaAvulsa(
          { descricao, categoria, valorTotal: valor, data, observacoesPt: observacoes ?? "" },
          jaPaga ? { dataPagamento: data, formaPagamento: formaPagamento ?? null } : undefined,
        );
        invalidarCache();
        return { registrada: true, id: despesa.id, descricao: despesa.descricao, valor, data, categoria, status: jaPaga ? "pago" : "pendente" };
      }),
  );

  server.registerTool(
    "listar_servicos",
    {
      title: "Listar serviços",
      description: "Lista os serviços ativos do salão com id, preço padrão e duração (minutos).",
      inputSchema: {},
      annotations: leitura,
    },
    () =>
      executar(async () => {
        const servicos = await prisma.servico.findMany({
          where: { status: "ativo" },
          orderBy: { nomePt: "asc" },
          select: { id: true, nomePt: true, categoria: true, precoPadrao: true, precoVariavel: true, duracaoPadraoMin: true },
        });
        return { total: servicos.length, moeda: "USD", servicos };
      }),
  );

  server.registerTool(
    "cadastrar_cliente",
    {
      title: "Cadastrar cliente",
      description: "Cadastra uma cliente nova. Antes, use buscar_cliente para evitar duplicidade.",
      inputSchema: {
        nome: z.string().trim().min(1).max(120).describe("Nome completo."),
        nomePreferencia: z.string().trim().max(60).optional().describe("Como gosta de ser chamada."),
        telefone: z.string().trim().max(30).optional().describe("Telefone com DDD/código do país."),
        canalPreferido: z.enum(["whatsapp", "sms", "ambos"]).default("whatsapp"),
        idioma: z.enum(["pt", "en", "bilingue"]).default("pt"),
        observacoes: z.string().max(1000).optional(),
        aniversarioDia: z.number().int().min(1).max(31).optional().describe("Dia do aniversário (com o mês)."),
        aniversarioMes: z.number().int().min(1).max(12).optional().describe("Mês do aniversário (com o dia)."),
        aniversarioAno: z.number().int().min(1900).max(2100).optional().describe("Ano de nascimento (opcional)."),
        consentimentoWhatsapp: z.boolean().optional().describe("true se a cliente aceitou receber mensagens automáticas pelo WhatsApp."),
        consentimentoSms: z.boolean().optional().describe("true se a cliente aceitou receber SMS automáticos."),
      },
      annotations: escrita,
    },
    ({ nome, nomePreferencia, telefone, canalPreferido, idioma, observacoes, aniversarioDia, aniversarioMes, aniversarioAno, consentimentoWhatsapp, consentimentoSms }) =>
      executar(async () => {
        if ((aniversarioDia === undefined) !== (aniversarioMes === undefined)) {
          throw new Error("Informe o dia e o mês do aniversário juntos.");
        }
        const cliente = await criarCliente({
          aniversarioDia: aniversarioDia ?? null,
          aniversarioMes: aniversarioMes ?? null,
          aniversarioAno: aniversarioAno ?? null,
          nome,
          nomePreferencia: nomePreferencia || null,
          contatoPrincipal: telefone
            ? { nomeContato: nome, telefone, relacao: "propria", idioma, canalPreferido, receberLembretes: true }
            : null,
          contatoSecundario: null,
          status: "ativa",
          ultimoAtendimento: "",
          proximoAgendamento: null,
          observacoesPt: observacoes ?? "",
          observacoesEn: "",
          avisosImportantesPt: [],
          avisosImportantesEn: [],
          valorPendente: 0,
          historico: [],
        });
        if (cliente.contatoPrincipal && (consentimentoWhatsapp || consentimentoSms)) {
          await registrarConsentimento(cliente.id, { whatsapp: consentimentoWhatsapp, sms: consentimentoSms }, "cadastro por voz (MCP)");
        }
        invalidarCache();
        return {
          cadastrada: true,
          id: cliente.id,
          nome: cliente.nome,
          telefone: cliente.contatoPrincipal?.telefone ?? null,
          aniversario: cliente.aniversarioDia ? `${cliente.aniversarioDia}/${cliente.aniversarioMes}` : null,
        };
      }),
  );

  server.registerTool(
    "criar_agendamento",
    {
      title: "Criar agendamento",
      description:
        "Cria um agendamento (status aguardando). Respeita expediente, dias de funcionamento e conflito de horário. " +
        "Sem horário de fim, usa a duração do serviço (ou a padrão do salão). Sem valor, usa o preço padrão do serviço.",
      inputSchema: {
        clienteId: z.string().trim().min(1).describe("Id da cliente (de buscar_cliente)."),
        servicoId: z.string().trim().min(1).optional().describe("Id do serviço (de listar_servicos)."),
        data: dataLocal,
        inicio: horario,
        fim: horario.optional(),
        valorEstimado: z.number().min(0).max(100000).optional(),
        observacoes: z.string().max(1000).optional(),
      },
      annotations: escrita,
    },
    ({ clienteId, servicoId, data, inicio, fim, valorEstimado, observacoes }) =>
      executar(async () => {
        const cliente = await prisma.cliente.findUnique({ where: { id: clienteId }, select: { id: true } });
        if (!cliente) throw new Error("Cliente não encontrada. Use buscar_cliente para obter o id.");
        const servico = servicoId
          ? await prisma.servico.findUnique({ where: { id: servicoId }, select: { precoPadrao: true, duracaoPadraoMin: true } })
          : null;
        if (servicoId && !servico) throw new Error("Serviço não encontrado. Use listar_servicos para obter o id.");
        const config = await prisma.configuracao.findFirst({ select: { agendaDuracaoPadraoMin: true } });
        const inicioMin = minutos(inicio);
        const fimMin = fim ? minutos(fim) : inicioMin + (servico?.duracaoPadraoMin ?? config?.agendaDuracaoPadraoMin ?? 60);
        const criado = await criarAgendamento({
          clienteId,
          servicoId: servicoId ?? null,
          status: "aguardando",
          data: isoToMMDDYYYY(data),
          inicioMin,
          fimMin,
          valorEstimado: valorEstimado ?? servico?.precoPadrao ?? null,
          observacoesPt: observacoes ?? "",
          observacoesEn: "",
        });
        invalidarCache();
        return { criado: true, agendamento: await resumoAgendamento(criado.id) };
      }),
  );

  server.registerTool(
    "alterar_status_agendamento",
    {
      title: "Confirmar, cancelar ou marcar falta",
      description:
        "Muda o status de um agendamento: confirmado (cliente confirmou), cancelado, ou naoCompareceu (falta). " +
        "Só vale para agendamentos aguardando ou confirmados.",
      inputSchema: {
        agendamentoId: z.string().trim().min(1).describe("Id do agendamento (ex.: AGD-000041)."),
        status: z.enum(["confirmado", "cancelado", "naoCompareceu"]),
      },
      annotations: escrita,
    },
    ({ agendamentoId, status }) =>
      executar(async () => {
        await atualizarStatusAgendamento(agendamentoId, status);
        invalidarCache();
        return { alterado: true, agendamento: await resumoAgendamento(agendamentoId) };
      }),
  );

  server.registerTool(
    "remarcar_agendamento",
    {
      title: "Remarcar agendamento",
      description:
        "Muda data e horário de um agendamento (aguardando, confirmado ou cancelado). Volta para 'aguardando' até a cliente confirmar. " +
        "Sem horário de fim, mantém a mesma duração.",
      inputSchema: {
        agendamentoId: z.string().trim().min(1),
        novaData: dataLocal,
        novoInicio: horario,
        novoFim: horario.optional(),
      },
      annotations: escrita,
    },
    ({ agendamentoId, novaData, novoInicio, novoFim }) =>
      executar(async () => {
        const atual = await prisma.agendamento.findUnique({ where: { id: agendamentoId }, select: { inicioMin: true, fimMin: true } });
        if (!atual) throw new Error("Agendamento não encontrado.");
        const inicioMin = minutos(novoInicio);
        const fimMin = novoFim ? minutos(novoFim) : inicioMin + (atual.fimMin - atual.inicioMin);
        await reagendarAgendamento(agendamentoId, isoToMMDDYYYY(novaData), inicioMin, fimMin);
        invalidarCache();
        return { remarcado: true, agendamento: await resumoAgendamento(agendamentoId) };
      }),
  );

  registrarFerramentasGestao(server);
  registrarFerramentasMensagens(server);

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
