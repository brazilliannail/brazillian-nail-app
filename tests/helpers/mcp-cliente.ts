import { createHash, randomBytes } from "node:crypto";
import { POST as autorizarPost } from "@/app/api/mcp/oauth/autorizar/route";
import { POST as registrar } from "@/app/api/mcp/oauth/registrar/route";
import { POST as token } from "@/app/api/mcp/oauth/token/route";
import { POST as mcpPost } from "@/app/api/mcp/route";

/** Cliente MCP de teste: faz o fluxo OAuth completo contra as rotas e chama ferramentas. Usa só o
 * banco PostgreSQL em memória dos testes (tests/setup/test-db-env.ts), nunca dados reais. */

export const ORIGEM = "https://salao.example.test";
export const CHAVE = "chave-de-teste-com-mais-de-24-caracteres";
export const CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect";

export async function conectarMcp(nomeCliente = "ChatGPT") {
  const reg = await registrar(new Request(`${ORIGEM}/api/mcp/oauth/registrar`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: nomeCliente, redirect_uris: [CALLBACK] }),
  }));
  const { client_id } = await reg.json();
  const verifier = randomBytes(32).toString("base64url");
  const form = new FormData();
  form.set("client_id", client_id);
  form.set("redirect_uri", CALLBACK);
  form.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
  form.set("state", "s");
  form.set("chave", CHAVE);
  const autorizado = await autorizarPost(new Request(`${ORIGEM}/api/mcp/oauth/autorizar`, { method: "POST", body: form }));
  const code = new URL(autorizado.headers.get("Location")!).searchParams.get("code")!;
  const tokens = await (await token(new Request(`${ORIGEM}/api/mcp/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, client_id, redirect_uri: CALLBACK, code_verifier: verifier }),
  }))).json();
  return { client_id: client_id as string, access_token: tokens.access_token as string, refresh_token: tokens.refresh_token as string };
}

export function trocarToken(body: Record<string, string>, headers: Record<string, string> = {}) {
  return token(new Request(`${ORIGEM}/api/mcp/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(body),
  }));
}

export async function chamarFerramenta(accessToken: string, name: string, args: object) {
  const resposta = await mcpPost(new Request(`${ORIGEM}/api/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }));
  const { result } = await resposta.json();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- respostas JSON lidas livremente nos testes
  return result as { structuredContent?: Record<string, any>; isError?: boolean; content: { text: string }[] };
}
