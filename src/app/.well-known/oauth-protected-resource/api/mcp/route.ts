import { agendaReadScope, getAgendaMcpConfig } from "@/lib/agenda-mcp-auth";

export function GET() {
  const config = getAgendaMcpConfig();
  if (!config) return new Response(null, { status: 404 });
  return Response.json({
    resource: config.resource,
    authorization_servers: [config.issuer],
    scopes_supported: [agendaReadScope],
    bearer_methods_supported: ["header"],
  });
}
