import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { expect, it, vi } from "vitest";
import { GET as getMetadata } from "@/app/.well-known/oauth-protected-resource/api/mcp/route";
import { POST } from "@/app/api/mcp/route";

it("publica as ferramentas de consulta e exige token com audiência, sujeito e escopo autorizados", async () => {
  const resource = "https://agenda.example.test/api/mcp";
  const issuer = "https://auth.example.test";
  const subject = "responsavel-pela-agenda";
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const key = await exportJWK(publicKey);
  const fetchJwks = vi.fn(async () => Response.json({ keys: [{ ...key, kid: "test-key" }] }));
  const token = (sub = subject, scope = "agenda:read", audience = resource) => new SignJWT({ scope })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(sub)
    .setExpirationTime("5m")
    .sign(privateKey);

  const request = (method: string, params: object, bearer?: string) => POST(new Request(resource, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(bearer && { Authorization: `Bearer ${bearer}` }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));

  vi.stubEnv("AGENDA_MCP_RESOURCE", undefined);
  try {
    expect((await request("tools/list", {})).status).toBe(404);
    vi.stubEnv("AGENDA_MCP_RESOURCE", resource);
    vi.stubEnv("AGENDA_MCP_ISSUER", issuer);
    vi.stubEnv("AGENDA_MCP_JWKS_URL", `${issuer}/jwks`);
    vi.stubEnv("AGENDA_MCP_SUBJECT", subject);
    vi.stubGlobal("fetch", fetchJwks);

    const semToken = await request("tools/list", {});
    expect(semToken.status).toBe(401);
    expect(semToken.headers.get("WWW-Authenticate")).toContain("/.well-known/oauth-protected-resource/api/mcp");
    expect(await getMetadata().json()).toMatchObject({ resource, authorization_servers: [issuer] });
    expect((await request("tools/list", {}, await token(subject, "agenda:read", issuer))).status).toBe(401);
    expect((await request("tools/list", {}, await token("outro-usuario"))).status).toBe(403);
    expect((await request("tools/list", {}, await token(subject, "outro:escopo"))).status).toBe(403);

    const bearer = await token();
    const inicializacao = await request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "agenda-mcp-test", version: "1.0.0" },
    }, bearer);
    expect(await inicializacao.json()).toMatchObject({
      result: { serverInfo: { name: "brazillian-nail" } },
    });
    const toolsResponse = await request("tools/list", {}, bearer);
    expect(toolsResponse.headers.get("Cache-Control")).toBe("no-store");
    const { result } = await toolsResponse.json();
    expect(result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
      "consultar_agenda_do_dia", "listar_horarios_livres",
    ]);

    const response = await request("tools/call", {
      name: "consultar_agenda_do_dia",
      arguments: { data: "2027-06-01", nomeCliente: "Maria" },
    }, bearer);
    expect(await response.json()).toMatchObject({
      result: { structuredContent: { data: "2027-06-01", agendamentos: [], fuso: "America/New_York" } },
    });
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
