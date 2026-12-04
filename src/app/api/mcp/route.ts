import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { consultarAgendaDoDia, consultarHorariosLivres } from "@/lib/agenda-consultas";
import { agendaReadScope, authorizeAgendaMcp, getAgendaMcpConfig, getAgendaMcpMetadataUrl } from "@/lib/agenda-mcp-auth";
import { formatMinutesAsTime } from "@/lib/date";

const dataLocal = z.iso.date().describe("Data no fuso America/New_York, em AAAA-MM-DD.");
const readOnly = { readOnlyHint: true, openWorldHint: false };
const oauth = { securitySchemes: [{ type: "oauth2", scopes: [agendaReadScope] }] };

function criarServidor() {
  const server = new McpServer({ name: "brazillian-nail", version: "0.1.0" });
  server.registerTool("listar_horarios_livres", {
    description: "Consulta horários livres na agenda do salão para uma data e duração de serviço.",
    inputSchema: { data: dataLocal, duracaoMin: z.number().int().min(1).max(1440).optional() },
    annotations: readOnly,
    _meta: oauth,
  }, async ({ data, duracaoMin }) => {
    const resultado = await consultarHorariosLivres(data, duracaoMin);
    const horarios = resultado.horarios.map(({ inicioMin, fimMin }) => ({
      inicio: formatMinutesAsTime(inicioMin),
      fim: formatMinutesAsTime(fimMin),
    }));
    const resposta = { ...resultado, horarios, fuso: "America/New_York" };
    return { content: [{ type: "text", text: JSON.stringify(resposta) }], structuredContent: resposta };
  });

  server.registerTool("consultar_agenda_do_dia", {
    description: "Consulta agendamentos de uma data, com filtro opcional pelo nome da cliente.",
    inputSchema: { data: dataLocal, nomeCliente: z.string().trim().min(1).max(120).optional() },
    annotations: readOnly,
    _meta: oauth,
  }, async ({ data, nomeCliente }) => {
    const agendamentos = (await consultarAgendaDoDia(data, nomeCliente)).map((item) => ({
      id: item.id,
      cliente: item.cliente.nomePreferencia || item.cliente.nome,
      servico: item.servico?.nomePt ?? null,
      status: item.status,
      inicio: formatMinutesAsTime(item.inicioMin),
      fim: formatMinutesAsTime(item.fimMin),
    }));
    const resposta = { data, agendamentos, fuso: "America/New_York" };
    return { content: [{ type: "text", text: JSON.stringify(resposta) }], structuredContent: resposta };
  });

  return server;
}

export async function POST(request: Request) {
  const config = getAgendaMcpConfig();
  if (!config) return new Response(null, { status: 404 });

  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(config.resource).origin && origin !== "https://chatgpt.com") {
    return new Response(null, { status: 403 });
  }

  const status = await authorizeAgendaMcp(request, config);
  if (status !== 200) {
    const metadata = getAgendaMcpMetadataUrl(config.resource);
    const error = status === 403 ? ', error="insufficient_scope"' : "";
    return new Response(null, {
      status,
      headers: { "WWW-Authenticate": `Bearer resource_metadata="${metadata}", scope="${agendaReadScope}"${error}` },
    });
  }

  const server = criarServidor();
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    response.headers.set("Cache-Control", "no-store");
    return response;
  } finally {
    await server.close();
  }
}
