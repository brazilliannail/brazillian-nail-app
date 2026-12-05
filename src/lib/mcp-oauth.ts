import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";

/**
 * Servidor OAuth 2.1 mínimo e sem estado para o MCP do Brazillian Nail.
 *
 * Claude e ChatGPT só conectam servidores MCP remotos por OAuth (ou sem autenticação). Para não
 * depender de um provedor externo nem de tabelas novas no banco, tudo aqui é assinado com uma
 * chave derivada de `MCP_CHAVE_ACESSO`:
 * - registro dinâmico de cliente (RFC 7591): o `client_id` é um JWT com as URLs de retorno;
 * - código de autorização: JWT de 5 minutos, ligado ao cliente, à URL de retorno e ao PKCE (S256);
 * - token de acesso (1 h) e token de renovação (90 dias), com `typ` e audiência distintos.
 *
 * A aprovação do acesso exige digitar a própria `MCP_CHAVE_ACESSO` na tela de autorização.
 * Trocar o valor dessa variável na Vercel invalida imediatamente todos os tokens emitidos.
 */

export const MCP_ESCOPO = "brazillian-nail";
export const MCP_PATH = "/api/mcp";
export const MCP_OAUTH_PATH = "/api/mcp/oauth";
const ACCESS_TTL_S = 60 * 60;
const REFRESH_TTL_S = 90 * 24 * 60 * 60;
const CODE_TTL_S = 5 * 60;
const TAMANHO_MINIMO_CHAVE = 24;

export function getChaveMcp(): string | null {
  const chave = process.env.MCP_CHAVE_ACESSO?.trim();
  return chave && chave.length >= TAMANHO_MINIMO_CHAVE ? chave : null;
}

function segredoAssinatura(chave: string) {
  return new Uint8Array(createHmac("sha256", chave).update("brazillian-nail-mcp-oauth-v1").digest());
}

export function chaveConfere(digitada: string, chave: string) {
  const a = createHash("sha256").update(digitada.trim()).digest();
  const b = createHash("sha256").update(chave).digest();
  return timingSafeEqual(a, b);
}

/** Origem pública (https://host) a partir da requisição; atrás da Vercel o host já vem correto. */
export function origemPublica(request: Request) {
  const url = new URL(request.url);
  const host = request.headers.get("x-forwarded-host") ?? url.host;
  const proto = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  return `${proto}://${host}`;
}

export function urlsMcp(origem: string) {
  return {
    resource: `${origem}${MCP_PATH}`,
    issuer: origem,
    resourceMetadata: `${origem}/.well-known/oauth-protected-resource${MCP_PATH}`,
    authorizationEndpoint: `${origem}${MCP_OAUTH_PATH}/autorizar`,
    tokenEndpoint: `${origem}${MCP_OAUTH_PATH}/token`,
    registrationEndpoint: `${origem}${MCP_OAUTH_PATH}/registrar`,
  };
}

export function metadadosRecurso(origem: string) {
  const urls = urlsMcp(origem);
  return {
    resource: urls.resource,
    authorization_servers: [urls.issuer],
    scopes_supported: [MCP_ESCOPO, "offline_access"],
    bearer_methods_supported: ["header"],
    resource_name: "Brazillian Nail",
  };
}

export function metadadosServidorAutorizacao(origem: string) {
  const urls = urlsMcp(origem);
  return {
    issuer: urls.issuer,
    authorization_endpoint: urls.authorizationEndpoint,
    token_endpoint: urls.tokenEndpoint,
    registration_endpoint: urls.registrationEndpoint,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    // offline_access: Claude/ChatGPT pedem token de renovação e não precisam abrir o login de novo.
    scopes_supported: [MCP_ESCOPO, "offline_access"],
  };
}

export const cabecalhosCors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
};

export function jsonOAuth(body: unknown, status = 200, extra: Record<string, string> = {}) {
  return Response.json(body, {
    status,
    headers: { ...cabecalhosCors, "Cache-Control": "no-store", ...extra },
  });
}

export function erroOAuth(error: string, descricao: string, status = 400) {
  return jsonOAuth({ error, error_description: descricao }, status);
}

/* ---------------------------------------------------------------- URLs de retorno */

function ehLoopback(url: URL) {
  return url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
}

export function urlRetornoValida(valor: unknown): valor is string {
  if (typeof valor !== "string" || valor.length > 500) return false;
  try {
    const url = new URL(valor);
    if (url.hash || url.username || url.password) return false;
    return url.protocol === "https:" || ehLoopback(url);
  } catch {
    return false;
  }
}

/** Loopback (Claude Code, MCP Inspector) usa porta aleatória: compara ignorando a porta (RFC 8252 §7.3). */
export function urlRetornoRegistrada(pedida: string, registradas: string[]) {
  if (registradas.includes(pedida)) return true;
  let alvo: URL;
  try {
    alvo = new URL(pedida);
  } catch {
    return false;
  }
  if (!ehLoopback(alvo)) return false;
  return registradas.some((r) => {
    try {
      const reg = new URL(r);
      return ehLoopback(reg) && reg.hostname === alvo.hostname && reg.pathname === alvo.pathname && reg.search === alvo.search;
    } catch {
      return false;
    }
  });
}

/* ---------------------------------------------------------------- tokens assinados */

type ClienteRegistrado = { redirectUris: string[]; nome: string };

export async function emitirClientId(chave: string, origem: string, cliente: ClienteRegistrado) {
  return new SignJWT({ typ: "client", r: cliente.redirectUris, n: cliente.nome })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(origem)
    .setIssuedAt()
    .sign(segredoAssinatura(chave));
}

export async function lerClientId(chave: string, origem: string, clientId: string): Promise<ClienteRegistrado | null> {
  try {
    const { payload } = await jwtVerify(clientId, segredoAssinatura(chave), { issuer: origem, algorithms: ["HS256"] });
    if (payload.typ !== "client" || !Array.isArray(payload.r)) return null;
    const redirectUris = payload.r.filter((u): u is string => typeof u === "string");
    return { redirectUris, nome: typeof payload.n === "string" ? payload.n : "Cliente MCP" };
  } catch {
    return null;
  }
}

function hashCurto(valor: string) {
  return createHash("sha256").update(valor).digest("base64url").slice(0, 32);
}

export async function emitirCodigo(
  chave: string,
  origem: string,
  dados: { clientId: string; redirectUri: string; codeChallenge: string },
) {
  return new SignJWT({ typ: "code", cid: hashCurto(dados.clientId), ru: dados.redirectUri, cc: dados.codeChallenge })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(origem)
    .setAudience(`${origem}${MCP_OAUTH_PATH}/token`)
    .setIssuedAt()
    .setExpirationTime(`${CODE_TTL_S}s`)
    .sign(segredoAssinatura(chave));
}

export function desafioPkce(verifier: string) {
  return createHash("sha256").update(verifier).digest("base64url");
}

export async function trocarCodigo(
  chave: string,
  origem: string,
  dados: { code: string; clientId: string; redirectUri: string; codeVerifier: string },
) {
  try {
    const { payload } = await jwtVerify(dados.code, segredoAssinatura(chave), {
      issuer: origem,
      audience: `${origem}${MCP_OAUTH_PATH}/token`,
      algorithms: ["HS256"],
      requiredClaims: ["exp"],
    });
    if (payload.typ !== "code") return false;
    if (payload.cid !== hashCurto(dados.clientId)) return false;
    if (payload.ru !== dados.redirectUri) return false;
    if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(dados.codeVerifier)) return false;
    return payload.cc === desafioPkce(dados.codeVerifier);
  } catch {
    return false;
  }
}

export async function emitirTokens(chave: string, origem: string, clientId: string) {
  return emitirTokensParaCid(chave, origem, hashCurto(clientId));
}

async function emitirTokensParaCid(chave: string, origem: string, cid: string) {
  const segredo = segredoAssinatura(chave);
  const { resource } = urlsMcp(origem);
  const accessToken = await new SignJWT({ typ: "access", scope: MCP_ESCOPO, cid })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(origem)
    .setAudience(resource)
    .setSubject("brazillian-nail")
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TTL_S}s`)
    .sign(segredo);
  const refreshToken = await new SignJWT({ typ: "refresh", cid })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(origem)
    .setAudience(`${origem}${MCP_OAUTH_PATH}/token`)
    .setIssuedAt()
    .setExpirationTime(`${REFRESH_TTL_S}s`)
    .sign(segredo);
  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TTL_S,
    refresh_token: refreshToken,
    scope: MCP_ESCOPO,
  };
}

/**
 * Renova os tokens (com rotação: um novo token de renovação de 90 dias a cada uso). Se o cliente
 * não reenviar o client_id na renovação, vale o cliente gravado no próprio token assinado; se
 * reenviar, ele precisa bater. Devolve null quando o token não é válido (resposta invalid_grant).
 */
export async function renovarTokens(chave: string, origem: string, refreshToken: string, clientId?: string) {
  try {
    const { payload } = await jwtVerify(refreshToken, segredoAssinatura(chave), {
      issuer: origem,
      audience: `${origem}${MCP_OAUTH_PATH}/token`,
      algorithms: ["HS256"],
      requiredClaims: ["exp"],
    });
    if (payload.typ !== "refresh" || typeof payload.cid !== "string") return null;
    if (clientId && payload.cid !== hashCurto(clientId)) return null;
    return emitirTokensParaCid(chave, origem, payload.cid);
  } catch {
    return null;
  }
}

/** client_id enviado no corpo ou, por clientes que usam client_secret_basic, no cabeçalho Basic. */
export function clientIdDaRequisicao(request: Request, corpo: Record<string, string>) {
  if (corpo.client_id) return corpo.client_id;
  const basic = /^Basic\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!basic) return "";
  try {
    const [id] = Buffer.from(basic, "base64").toString("utf8").split(":");
    return decodeURIComponent(id ?? "");
  } catch {
    return "";
  }
}

export async function validarAccessToken(chave: string, origem: string, request: Request) {
  const token = /^Bearer\s+([^\s]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, segredoAssinatura(chave), {
      issuer: origem,
      audience: urlsMcp(origem).resource,
      algorithms: ["HS256"],
      requiredClaims: ["exp"],
    });
    return payload.typ === "access" && payload.scope === MCP_ESCOPO;
  } catch {
    return false;
  }
}

export function respostaNaoAutorizado(origem: string) {
  const { resourceMetadata } = urlsMcp(origem);
  return new Response(JSON.stringify({ error: "invalid_token", error_description: "Conecte-se novamente ao Brazillian Nail." }), {
    status: 401,
    headers: {
      ...cabecalhosCors,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadata}", scope="${MCP_ESCOPO}"`,
    },
  });
}

export function respostaNaoConfigurado() {
  return jsonOAuth(
    {
      error: "server_not_configured",
      error_description: "Defina MCP_CHAVE_ACESSO (mínimo 24 caracteres) nas variáveis de ambiente da Vercel e faça um novo deploy.",
    },
    503,
  );
}
