import { cabecalhosCors, getChaveMcp, jsonOAuth, metadadosServidorAutorizacao, origemPublica, respostaNaoConfigurado } from "@/lib/mcp-oauth";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  if (!getChaveMcp()) return respostaNaoConfigurado();
  return jsonOAuth(metadadosServidorAutorizacao(origemPublica(request)));
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: cabecalhosCors });
}
