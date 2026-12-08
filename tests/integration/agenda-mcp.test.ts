import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as metadadosAs } from "@/app/.well-known/oauth-authorization-server/route";
import { GET as metadadosRecurso } from "@/app/.well-known/oauth-protected-resource/api/mcp/route";
import { GET as autorizarGet, POST as autorizarPost } from "@/app/api/mcp/oauth/autorizar/route";
import { POST as registrar } from "@/app/api/mcp/oauth/registrar/route";
import { POST as token } from "@/app/api/mcp/oauth/token/route";
import { GET as mcpGet, POST as mcpPost } from "@/app/api/mcp/route";
import { prisma } from "@/lib/db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const ORIGEM = "https://salao.example.test";
const CHAVE = "chave-de-teste-com-mais-de-24-caracteres";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

beforeEach(() => vi.stubEnv("MCP_CHAVE_ACESSO", CHAVE));
afterEach(() => vi.unstubAllEnvs());

function rpc(method: string, params: object, bearer?: string) {
  return mcpPost(new Request(`${ORIGEM}/api/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(bearer && { Authorization: `Bearer ${bearer}` }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
}

async function conectar(redirectUri = CALLBACK, paginaEsperada = 200) {
  const reg = await registrar(new Request(`${ORIGEM}/api/mcp/oauth/registrar`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [CALLBACK, "http://localhost/callback"] }),
  }));
  expect(reg.status).toBe(201);
  const { client_id } = await reg.json();

  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const params = new URLSearchParams({
    response_type: "code", client_id, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: "S256", state: "xyz",
  });
  const pagina = await autorizarGet(new Request(`${ORIGEM}/api/mcp/oauth/autorizar?${params}`));
  expect(pagina.status).toBe(paginaEsperada);
  if (paginaEsperada === 200) expect(await pagina.text()).toContain("Chave de acesso");

  const enviar = (chave: string) => {
    const form = new FormData();
    for (const k of ["client_id", "redirect_uri", "code_challenge", "state"]) form.set(k, params.get(k)!);
    form.set("chave", chave);
    return autorizarPost(new Request(`${ORIGEM}/api/mcp/oauth/autorizar`, { method: "POST", body: form }));
  };
  return { client_id, verifier, enviar };
}

it("sem MCP_CHAVE_ACESSO o endpoint avisa que não está configurado", async () => {
  vi.stubEnv("MCP_CHAVE_ACESSO", "");
  expect((await rpc("tools/list", {})).status).toBe(503);
});

it("publica metadados OAuth e exige token Bearer", async () => {
  const semToken = await rpc("tools/list", {});
  expect(semToken.status).toBe(401);
  expect(semToken.headers.get("WWW-Authenticate")).toContain(`${ORIGEM}/.well-known/oauth-protected-resource/api/mcp`);
  expect((await mcpGet(new Request(`${ORIGEM}/api/mcp`))).status).toBe(401);
  expect(await metadadosRecurso(new Request(`${ORIGEM}/.well-known/oauth-protected-resource/api/mcp`)).json())
    .toMatchObject({ resource: `${ORIGEM}/api/mcp`, authorization_servers: [ORIGEM] });
  expect(await metadadosAs(new Request(`${ORIGEM}/.well-known/oauth-authorization-server`)).json()).toMatchObject({
    issuer: ORIGEM,
    registration_endpoint: `${ORIGEM}/api/mcp/oauth/registrar`,
    code_challenge_methods_supported: ["S256"],
  });
  expect((await rpc("tools/list", {}, "token-inventado")).status).toBe(401);
});

it("fluxo OAuth completo: chave errada recusa, chave certa libera as ferramentas e o refresh funciona", async () => {
  const { client_id, verifier, enviar } = await conectar();

  const errada = await enviar("chave-errada");
  expect(errada.status).toBe(401);
  expect(await errada.text()).toContain("Chave incorreta");

  const certa = await enviar(CHAVE);
  expect(certa.status).toBe(303);
  const destino = new URL(certa.headers.get("Location")!);
  expect(destino.origin + destino.pathname).toBe(CALLBACK);
  expect(destino.searchParams.get("state")).toBe("xyz");
  const code = destino.searchParams.get("code")!;

  const trocar = (body: Record<string, string>) => token(new Request(`${ORIGEM}/api/mcp/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  }));

  expect((await trocar({ grant_type: "authorization_code", code, client_id, redirect_uri: CALLBACK, code_verifier: "x".repeat(43) })).status).toBe(400);
  const tokens = await (await trocar({ grant_type: "authorization_code", code, client_id, redirect_uri: CALLBACK, code_verifier: verifier })).json();
  expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600 });

  const init = await rpc("initialize", {
    protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "teste", version: "1.0.0" },
  }, tokens.access_token);
  expect(await init.json()).toMatchObject({ result: { serverInfo: { name: "brazillian-nail" } } });

  const lista = await (await rpc("tools/list", {}, tokens.access_token)).json();
  expect(lista.result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
    "alterar_status_agendamento", "alterar_status_cliente", "aniversariantes_com_links", "buscar_cliente", "cadastrar_cliente",
    "concluir_atendimento", "consultar_agenda_do_dia", "criar_agendamento", "editar_agendamento", "editar_cliente",
    "enviar_lembrete", "enviar_mensagem_personalizada", "listar_aniversariantes", "listar_despesas",
    "listar_horarios_livres", "listar_servicos", "listar_valores_pendentes", "preparar_link_whatsapp",
    "preparar_mensagem_aniversario", "registrar_despesa", "registrar_pagamento_pendente",
    "relatorio_do_periodo", "remarcar_agendamento", "resumo_mensagens",
  ]);

  const renovado = await (await trocar({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id })).json();
  expect(renovado.access_token).toBeTruthy();
  expect((await trocar({ grant_type: "refresh_token", refresh_token: tokens.access_token, client_id })).status).toBe(400);

  // Trocar a chave na Vercel invalida tudo o que já foi emitido.
  vi.stubEnv("MCP_CHAVE_ACESSO", "outra-chave-com-mais-de-24-caracteres!!");
  expect((await rpc("tools/list", {}, renovado.access_token)).status).toBe(401);
});

it("aceita retorno loopback em qualquer porta e recusa URL de retorno não registrada", async () => {
  const loop = await conectar("http://localhost:53682/callback");
  expect((await loop.enviar(CHAVE)).status).toBe(303);
  const outra = await conectar("https://atacante.example/cb", 400);
  const resp = await outra.enviar(CHAVE);
  expect(resp.status).toBe(400);
});

async function tokenDeAcesso() {
  const { client_id, verifier, enviar } = await conectar();
  const code = new URL((await enviar(CHAVE)).headers.get("Location")!).searchParams.get("code")!;
  const { access_token } = await (await token(new Request(`${ORIGEM}/api/mcp/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, client_id, redirect_uri: CALLBACK, code_verifier: verifier }),
  }))).json();
  return access_token as string;
}

it("cadastra cliente, agenda, confirma, bloqueia conflito, remarca e cancela", async () => {
  const access_token = await tokenDeAcesso();
  const chamar = async (name: string, args: object) => (await (await rpc("tools/call", { name, arguments: args }, access_token)).json()).result;

  await prisma.servico.create({
    data: { id: "SRV-009901", numeroSequencial: 9901, nomePt: "Pé e mão", categoria: "manicure", precoPadrao: 55, duracaoPadraoMin: 90 },
  });
  const servicos = (await chamar("listar_servicos", {})).structuredContent.servicos;
  expect(servicos).toEqual(expect.arrayContaining([expect.objectContaining({ id: "SRV-009901", duracaoPadraoMin: 90 })]));

  const cliente = (await chamar("cadastrar_cliente", { nome: "Joana Teste MCP", telefone: "+1 407 555 0101" })).structuredContent;
  expect(cliente).toMatchObject({ cadastrada: true, nome: "Joana Teste MCP", telefone: "+1 407 555 0101" });
  expect((await chamar("buscar_cliente", { nome: "Joana Teste" })).structuredContent.total).toBe(1);
  expect((await chamar("cadastrar_cliente", { nome: "Sem fone", telefone: "12" })).isError).toBe(true);

  const data = "2028-03-07";
  const criado = (await chamar("criar_agendamento", { clienteId: cliente.id, servicoId: "SRV-009901", data, inicio: "10:00" })).structuredContent;
  expect(criado.agendamento).toMatchObject({ status: "aguardando", inicio: "10:00 AM", fim: "11:30 AM", servico: "Pé e mão", valorEstimado: 55 });
  const id = criado.agendamento.id;

  const conflito = await chamar("criar_agendamento", { clienteId: cliente.id, data, inicio: "11:00", fim: "12:00" });
  expect(conflito.isError).toBe(true);
  expect(conflito.content[0].text).toContain("Já existe um agendamento");
  expect((await chamar("criar_agendamento", { clienteId: cliente.id, data, inicio: "06:00", fim: "07:00" })).isError).toBe(true);
  expect((await chamar("criar_agendamento", { clienteId: "CLI-999999", data, inicio: "13:00" })).isError).toBe(true);

  expect((await chamar("alterar_status_agendamento", { agendamentoId: id, status: "confirmado" })).structuredContent.agendamento.status).toBe("confirmado");

  const remarcado = (await chamar("remarcar_agendamento", { agendamentoId: id, novaData: "2028-03-08", novoInicio: "14:00" })).structuredContent;
  expect(remarcado.agendamento).toMatchObject({ data: "2028-03-08", inicio: "2:00 PM", fim: "3:30 PM", status: "aguardando" });

  expect((await chamar("alterar_status_agendamento", { agendamentoId: id, status: "cancelado" })).structuredContent.agendamento.status).toBe("cancelado");
  expect((await chamar("alterar_status_agendamento", { agendamentoId: id, status: "confirmado" })).isError).toBe(true);
  expect((await chamar("consultar_agenda_do_dia", { data: "2028-03-08" })).structuredContent.total).toBe(0);
});

it("ferramentas consultam agenda e relatório e registram despesa paga", async () => {
  const { client_id, verifier, enviar } = await conectar();
  const code = new URL((await enviar(CHAVE)).headers.get("Location")!).searchParams.get("code")!;
  const { access_token } = await (await token(new Request(`${ORIGEM}/api/mcp/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, client_id, redirect_uri: CALLBACK, code_verifier: verifier }),
  }))).json();

  const chamar = async (name: string, args: object) => (await (await rpc("tools/call", { name, arguments: args }, access_token)).json()).result;

  expect(await chamar("consultar_agenda_do_dia", { data: "2027-06-01", nomeCliente: "Ninguém" }))
    .toMatchObject({ structuredContent: { data: "2027-06-01", total: 0, agendamentos: [] } });

  const despesa = await chamar("registrar_despesa", {
    descricao: "Esmaltes - Amazon", valor: 45.9, data: "2027-06-02", categoria: "comprasEquipamentos", formaPagamento: "cartaoCredito",
  });
  expect(despesa.structuredContent).toMatchObject({ registrada: true, status: "pago" });
  const lancamento = await prisma.lancamentoDespesa.findFirst({ where: { despesaId: despesa.structuredContent.id } });
  expect(lancamento).toMatchObject({ status: "pago", valorCentavos: 4590, dataPagamento: "2027-06-02", formaPagamento: "cartaoCredito" });

  const lista = await chamar("listar_despesas", { dataInicio: "2027-06-01", dataFim: "2027-06-07" });
  expect(lista.structuredContent).toMatchObject({ totalPago: 45.9 });

  const relatorio = await chamar("relatorio_do_periodo", { dataInicio: "2027-06-01", dataFim: "2027-06-07" });
  expect(relatorio.structuredContent).toMatchObject({ despesas: { totalPago: 45.9 }, saldoOperacional: { despesasPagas: 45.9 } });

  const invalido = await chamar("relatorio_do_periodo", { dataInicio: "2027-06-07", dataFim: "2027-06-01" });
  expect(invalido.isError).toBe(true);

  expect((await chamar("listar_valores_pendentes", {})).structuredContent).toHaveProperty("pendencias");
  expect((await chamar("buscar_cliente", { nome: "zzz" })).structuredContent).toMatchObject({ total: 0 });
});
