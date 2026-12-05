import {
  cabecalhosCors,
  emitirTokens,
  erroOAuth,
  getChaveMcp,
  jsonOAuth,
  lerClientId,
  origemPublica,
  respostaNaoConfigurado,
  clientIdDaRequisicao,
  renovarTokens,
  trocarCodigo,
} from "@/lib/mcp-oauth";

export const dynamic = "force-dynamic";

async function lerParametros(request: Request): Promise<Record<string, string>> {
  const tipo = request.headers.get("content-type") ?? "";
  if (tipo.includes("application/json")) {
    const json = (await request.json()) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(json).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  }
  return Object.fromEntries(new URLSearchParams(await request.text()));
}

export async function POST(request: Request) {
  const chave = getChaveMcp();
  if (!chave) return respostaNaoConfigurado();
  const origem = origemPublica(request);

  let p: Record<string, string>;
  try {
    p = await lerParametros(request);
  } catch {
    return erroOAuth("invalid_request", "Corpo da requisição inválido.");
  }

  const clientId = clientIdDaRequisicao(request, p);
  if (clientId && !(await lerClientId(chave, origem, clientId))) {
    return erroOAuth("invalid_client", "Cliente não registrado.", 401);
  }

  if (p.grant_type === "authorization_code") {
    if (!clientId) return erroOAuth("invalid_client", "Informe o client_id.", 401);
    const ok = await trocarCodigo(chave, origem, {
      code: p.code ?? "",
      clientId,
      redirectUri: p.redirect_uri ?? "",
      codeVerifier: p.code_verifier ?? "",
    });
    if (!ok) return erroOAuth("invalid_grant", "Código de autorização inválido ou expirado.");
    return jsonOAuth(await emitirTokens(chave, origem, clientId));
  }

  if (p.grant_type === "refresh_token") {
    const tokens = await renovarTokens(chave, origem, p.refresh_token ?? "", clientId || undefined);
    if (!tokens) return erroOAuth("invalid_grant", "Token de renovação inválido ou expirado.");
    return jsonOAuth(tokens);
  }

  return erroOAuth("unsupported_grant_type", "Use authorization_code ou refresh_token.");
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: cabecalhosCors });
}
