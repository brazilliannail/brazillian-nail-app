import { createRemoteJWKSet, jwtVerify } from "jose";

export const agendaReadScope = "agenda:read";

export function getAgendaMcpConfig() {
  const { AGENDA_MCP_ISSUER, AGENDA_MCP_JWKS_URL, AGENDA_MCP_SUBJECT, AGENDA_MCP_RESOURCE } = process.env;
  if (!AGENDA_MCP_ISSUER || !AGENDA_MCP_JWKS_URL || !AGENDA_MCP_SUBJECT || !AGENDA_MCP_RESOURCE) return null;
  try {
    const resource = new URL(AGENDA_MCP_RESOURCE);
    if (resource.pathname !== "/api/mcp" || resource.search || resource.hash) return null;
    for (const value of [AGENDA_MCP_ISSUER, AGENDA_MCP_JWKS_URL, AGENDA_MCP_RESOURCE]) {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password) return null;
    }
  } catch {
    return null;
  }
  return { issuer: AGENDA_MCP_ISSUER, jwksUrl: AGENDA_MCP_JWKS_URL, subject: AGENDA_MCP_SUBJECT, resource: AGENDA_MCP_RESOURCE };
}

type AgendaMcpConfig = NonNullable<ReturnType<typeof getAgendaMcpConfig>>;
let jwks: { url: string; resolver: ReturnType<typeof createRemoteJWKSet> } | undefined;

export async function authorizeAgendaMcp(request: Request, config: AgendaMcpConfig) {
  const token = /^Bearer ([^\s]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return 401;

  try {
    if (jwks?.url !== config.jwksUrl) {
      jwks = { url: config.jwksUrl, resolver: createRemoteJWKSet(new URL(config.jwksUrl)) };
    }
    const { payload } = await jwtVerify(token, jwks.resolver, {
      issuer: config.issuer,
      audience: config.resource,
      algorithms: ["RS256", "ES256"],
      requiredClaims: ["exp", "sub"],
    });
    if (payload.sub !== config.subject) return 403;
    if (typeof payload.scope !== "string" || !payload.scope.split(" ").includes(agendaReadScope)) return 403;
    return 200;
  } catch {
    return 401;
  }
}

export function getAgendaMcpMetadataUrl(resource: string) {
  const url = new URL(resource);
  return new URL("/.well-known/oauth-protected-resource" + url.pathname, url.origin).href;
}
