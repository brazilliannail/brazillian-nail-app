import {
  cabecalhosCors,
  emitirClientId,
  erroOAuth,
  getChaveMcp,
  jsonOAuth,
  origemPublica,
  respostaNaoConfigurado,
  urlRetornoValida,
} from "@/lib/mcp-oauth";

export const dynamic = "force-dynamic";

/** Registro dinâmico de cliente (RFC 7591), usado por Claude e ChatGPT ao adicionar o conector. */
export async function POST(request: Request) {
  const chave = getChaveMcp();
  if (!chave) return respostaNaoConfigurado();

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return erroOAuth("invalid_client_metadata", "Corpo JSON inválido.");
  }

  const redirectUris = body.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > 10 || !redirectUris.every(urlRetornoValida)) {
    return erroOAuth("invalid_redirect_uri", "Informe redirect_uris com URLs https (ou http de loopback).");
  }
  const nome = typeof body.client_name === "string" ? body.client_name.slice(0, 100) : "Cliente MCP";

  const origem = origemPublica(request);
  const clientId = await emitirClientId(chave, origem, { redirectUris, nome });
  return jsonOAuth(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: nome,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
  );
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: cabecalhosCors });
}
