import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { CHAVE, chamarFerramenta, conectarMcp, trocarToken } from "../helpers/mcp-cliente";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

// Todos os dados abaixo vivem só no PostgreSQL em memória dos testes. Datas em 2029 para não
// colidir com outras suítes que compartilham o banco.
let token = "";
const chamar = (name: string, args: object) => chamarFerramenta(token, name, args);

beforeEach(() => vi.stubEnv("MCP_CHAVE_ACESSO", CHAVE));
afterEach(() => vi.unstubAllEnvs());

beforeAll(async () => {
  vi.stubEnv("MCP_CHAVE_ACESSO", CHAVE);
  token = (await conectarMcp()).access_token;
  await prisma.servico.createMany({
    data: [
      { id: "SRV-008801", numeroSequencial: 8801, nomePt: "Manicure", categoria: "manicure", precoPadrao: 30, duracaoPadraoMin: 60 },
      { id: "SRV-008802", numeroSequencial: 8802, nomePt: "Pedicure spa", categoria: "pedicure", precoPadrao: 60, duracaoPadraoMin: 90 },
    ],
  });
});

async function novaCliente(nome: string, telefone = "+1 407 555 0199") {
  return (await chamar("cadastrar_cliente", { nome, telefone })).structuredContent!;
}

async function novoAgendamento(clienteId: string, data: string, inicio: string, servicoId = "SRV-008801") {
  const r = await chamar("criar_agendamento", { clienteId, servicoId, data, inicio });
  expect(r.isError).toBeFalsy();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- resposta JSON lida livremente no teste
  return r.structuredContent!.agendamento as Record<string, any>;
}

it("editar_cliente altera só os campos pedidos, no mesmo cadastro", async () => {
  const c = await novaCliente("Ana Edição");
  const antes = await prisma.cliente.count();
  const r = (await chamar("editar_cliente", { clienteId: c.id, nomePreferencia: "Aninha", telefone: "+1 321 555 0000", observacoes: "Alérgica a acetona" })).structuredContent!;
  expect(r).toMatchObject({ id: c.id, nome: "Ana Edição", nomePreferencia: "Aninha", telefone: "+1 321 555 0000", observacoes: "Alérgica a acetona" });
  expect(await prisma.cliente.count()).toBe(antes);
  expect(await prisma.contato.count({ where: { clienteId: c.id } })).toBe(1);

  expect((await chamar("editar_cliente", { clienteId: c.id, nome: "Ana Maria Edição" })).structuredContent).toMatchObject({ nome: "Ana Maria Edição", nomePreferencia: "Aninha" });
  expect((await chamar("editar_cliente", { clienteId: c.id, telefone: "1" })).isError).toBe(true);
  expect((await chamar("editar_cliente", { clienteId: "CLI-999999", nome: "X" })).isError).toBe(true);

  const semFone = (await chamar("cadastrar_cliente", { nome: "Bia Sem Fone" })).structuredContent!;
  expect((await chamar("editar_cliente", { clienteId: semFone.id, telefone: "+1 407 555 7777" })).structuredContent!.telefone).toBe("+1 407 555 7777");
});

it("alterar_status_cliente desativa e reativa sem apagar histórico, e exige confirmação", async () => {
  const c = await novaCliente("Carla Status");
  await novoAgendamento(c.id, "2029-05-01", "10:00");
  expect((await chamar("alterar_status_cliente", { clienteId: c.id, ativa: false })).isError).toBe(true);
  expect((await chamar("alterar_status_cliente", { clienteId: c.id, ativa: false, confirmacao: false })).isError).toBe(true);

  const off = (await chamar("alterar_status_cliente", { clienteId: c.id, ativa: false, confirmacao: true })).structuredContent!;
  expect(off).toMatchObject({ status: "inativa", alterado: true, agendamentosFuturosAtivos: 1 });
  expect(await prisma.cliente.findUnique({ where: { id: c.id } })).toMatchObject({ status: "inativa" });
  expect(await prisma.agendamento.count({ where: { clienteId: c.id } })).toBe(1);
  expect((await chamar("alterar_status_cliente", { clienteId: c.id, ativa: false, confirmacao: true })).structuredContent).toMatchObject({ alterado: false });
  expect((await chamar("alterar_status_cliente", { clienteId: c.id, ativa: true, confirmacao: true })).structuredContent).toMatchObject({ status: "ativa", alterado: true });
});

it("editar_agendamento troca serviço, duração, valor e observações sem cancelar", async () => {
  const c = await novaCliente("Dani Edita");
  const a = await novoAgendamento(c.id, "2029-05-02", "10:00");
  expect(a).toMatchObject({ fim: "11:00 AM", valorEstimado: 30 });
  await chamar("alterar_status_agendamento", { agendamentoId: a.id, status: "confirmado" });

  const so = (await chamar("editar_agendamento", { agendamentoId: a.id, observacoes: "Trazer esmalte próprio", valorEstimado: 35 })).structuredContent!.agendamento;
  expect(so).toMatchObject({ status: "confirmado", valorEstimado: 35, fim: "11:00 AM" });

  const troca = (await chamar("editar_agendamento", { agendamentoId: a.id, servicoId: "SRV-008802" })).structuredContent!.agendamento;
  expect(troca).toMatchObject({ servico: "Pedicure spa", fim: "11:30 AM", valorEstimado: 60, status: "aguardando" });

  expect((await chamar("editar_agendamento", { agendamentoId: a.id, duracaoMin: 45 })).structuredContent!.agendamento).toMatchObject({ fim: "10:45 AM" });
  const outro = await novoAgendamento(c.id, "2029-05-02", "11:00");
  const conflito = await chamar("editar_agendamento", { agendamentoId: a.id, duracaoMin: 120 });
  expect(conflito.isError).toBe(true);
  expect(outro.status).toBe("aguardando");
  expect((await chamar("editar_agendamento", { agendamentoId: a.id })).isError).toBe(true);
  expect(await prisma.agendamento.findUnique({ where: { id: a.id } })).toMatchObject({ observacoesPt: "Trazer esmalte próprio", status: "aguardando" });
});

it("alterar_status_agendamento confirma, cancela e registra falta; remarcar_agendamento respeita as regras", async () => {
  const c = await novaCliente("Eva Status");
  const a = await novoAgendamento(c.id, "2029-05-03", "09:00");
  const b = await novoAgendamento(c.id, "2029-05-03", "13:00");
  const d = await novoAgendamento(c.id, "2029-05-03", "15:00");

  expect((await chamar("alterar_status_agendamento", { agendamentoId: a.id, status: "confirmado" })).structuredContent!.agendamento.status).toBe("confirmado");
  expect((await chamar("alterar_status_agendamento", { agendamentoId: a.id, status: "naoCompareceu" })).structuredContent!.agendamento.status).toBe("naoCompareceu");
  expect((await chamar("remarcar_agendamento", { agendamentoId: a.id, novaData: "2029-05-04", novoInicio: "10:00" })).isError).toBe(true);
  expect((await chamar("alterar_status_agendamento", { agendamentoId: a.id, status: "confirmado" })).isError).toBe(true);

  expect((await chamar("alterar_status_agendamento", { agendamentoId: b.id, status: "cancelado" })).structuredContent!.agendamento.status).toBe("cancelado");
  const reativado = (await chamar("remarcar_agendamento", { agendamentoId: b.id, novaData: "2029-05-04", novoInicio: "10:00" })).structuredContent!.agendamento;
  expect(reativado).toMatchObject({ status: "aguardando", data: "2029-05-04", inicio: "10:00 AM", fim: "11:00 AM" });

  expect((await chamar("remarcar_agendamento", { agendamentoId: d.id, novaData: "2029-05-04", novoInicio: "10:30" })).isError).toBe(true);
  expect((await chamar("remarcar_agendamento", { agendamentoId: d.id, novaData: "2029-05-04", novoInicio: "20:00" })).isError).toBe(true);
  expect((await chamar("remarcar_agendamento", { agendamentoId: "AGD-999999", novaData: "2029-05-04", novoInicio: "12:00" })).isError).toBe(true);
});

it("concluir_atendimento registra serviços, desconto, pagamento, gorjeta e pendência; pendência pode ser recebida depois", async () => {
  const c = await novaCliente("Fê Atendimento");
  const a = await novoAgendamento(c.id, "2029-05-05", "10:00");

  expect((await chamar("concluir_atendimento", { agendamentoId: a.id, valorRecebido: 10 })).isError).toBe(true);

  const r = await chamar("concluir_atendimento", {
    agendamentoId: a.id,
    servicos: [{ servicoId: "SRV-008801", valor: 35 }, { nome: "Decoração", valor: 15 }],
    desconto: 5,
    valorRecebido: 30,
    formaPagamento: "zelle",
    gorjeta: 8,
    horarioFim: "11:15",
  });
  expect(r.isError).toBeFalsy();
  expect(r.structuredContent!.atendimento).toMatchObject({
    status: "finalizadoParcial",
    valorDevido: 45,
    valorRecebido: 30,
    gorjeta: 8,
    saldoPendente: 15,
    servicos: [{ nome: "Manicure", valor: 35 }, { nome: "Decoração", valor: 15 }],
  });
  const atendimentoId = r.structuredContent!.atendimento.id;
  expect(await prisma.agendamento.findUnique({ where: { id: a.id } })).toMatchObject({ status: "concluido" });
  expect(await prisma.pagamento.count({ where: { atendimentoId } })).toBe(2);
  expect(await prisma.atendimento.findUnique({ where: { id: atendimentoId } })).toMatchObject({ horarioFim: "11:15 AM", duracaoMin: 75 });

  expect((await chamar("concluir_atendimento", { agendamentoId: a.id, valorRecebido: 0 })).isError).toBe(true);
  expect((await chamar("listar_valores_pendentes", {})).structuredContent!.pendencias).toEqual(
    expect.arrayContaining([expect.objectContaining({ atendimentoId, saldoPendente: 15 })]),
  );

  expect((await chamar("registrar_pagamento_pendente", { atendimentoId, valor: 20, formaPagamento: "dinheiro", data: "2029-05-06" })).isError).toBe(true);
  const quitado = (await chamar("registrar_pagamento_pendente", { atendimentoId, valor: 15, formaPagamento: "dinheiro", data: "2029-05-06" })).structuredContent!;
  expect(quitado.atendimento).toMatchObject({ status: "finalizadoPago", saldoPendente: 0, valorRecebido: 45 });
});

it("concluir_atendimento sem serviços usa o do agendamento; cortesia não cobra", async () => {
  const c = await novaCliente("Gabi Cortesia");
  const a = await novoAgendamento(c.id, "2029-05-07", "10:00", "SRV-008802");
  expect((await chamar("concluir_atendimento", { agendamentoId: a.id, valorRecebido: 60, formaPagamento: "cartaoCredito" })).structuredContent!.atendimento)
    .toMatchObject({ status: "finalizadoPago", valorDevido: 60, servicos: [{ nome: "Pedicure spa", valor: 60 }] });

  const b = await novoAgendamento(c.id, "2029-05-08", "10:00");
  expect((await chamar("concluir_atendimento", { agendamentoId: b.id, valorRecebido: 5, cortesia: true, formaPagamento: "dinheiro" })).isError).toBe(true);
  expect((await chamar("concluir_atendimento", { agendamentoId: b.id, valorRecebido: 0, cortesia: true })).structuredContent!.atendimento)
    .toMatchObject({ status: "finalizadoCortesia", valorRecebido: 0 });

  const cancelado = await novoAgendamento(c.id, "2029-05-09", "10:00");
  await chamar("alterar_status_agendamento", { agendamentoId: cancelado.id, status: "cancelado" });
  expect((await chamar("concluir_atendimento", { agendamentoId: cancelado.id, valorRecebido: 0 })).isError).toBe(true);
});

it("renovação de token funciona sem client_id e com autenticação Basic, sem pedir login de novo", async () => {
  const { client_id, refresh_token } = await conectarMcp();
  const semId = await trocarToken({ grant_type: "refresh_token", refresh_token });
  expect(semId.status).toBe(200);
  const r1 = await semId.json();
  expect(r1.refresh_token).toBeTruthy();

  const basic = Buffer.from(`${encodeURIComponent(client_id)}:`).toString("base64");
  expect((await trocarToken({ grant_type: "refresh_token", refresh_token: r1.refresh_token }, { Authorization: `Basic ${basic}` })).status).toBe(200);

  const outro = await conectarMcp("Outro cliente");
  expect((await trocarToken({ grant_type: "refresh_token", refresh_token, client_id: outro.client_id })).status).toBe(400);
  expect((await chamarFerramenta(r1.access_token, "listar_servicos", {})).isError).toBeFalsy();
});
