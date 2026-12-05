import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { atualizarAgendamento } from "@/lib/agenda-core";
import { mapAgendamentoRow } from "@/lib/agenda-repo";
import { concluirAtendimento, iniciarAtendimentoDoAgendamento, registrarPagamentoAdicional, updateAtendimento } from "@/lib/atendimentos-core";
import { saldoPendente, valorTotalDevido, type FormaPagamento } from "@/lib/atendimentos-mock";
import { alternarStatusCliente, atualizarCliente } from "@/lib/clientes-core";
import { getClienteById } from "@/lib/clientes-repo";
import { formatMinutesAsTime, isoToMMDDYYYY } from "@/lib/date";
import { prisma } from "@/lib/db";
import { FORMAS_PAGAMENTO_VALIDAS } from "@/lib/despesas-core";
import { hojeNoSalao } from "@/lib/mcp-consultas";
import { registrarConsentimento } from "@/lib/mensageria/consentimento";
import { escrita, executar, horario, invalidarCache, minutos, resumoAgendamento } from "@/lib/mcp-util";

/**
 * Ferramentas de gestão do MCP: editar cliente, ativar/desativar cliente, editar agendamento,
 * concluir atendimento e receber valor pendente. Todas delegam para os mesmos núcleos usados
 * pelas telas (`*-core.ts`), então valem as mesmas validações. Nenhuma apaga registros.
 */

const formaPagamento = z
  .enum(FORMAS_PAGAMENTO_VALIDAS as [FormaPagamento, ...FormaPagamento[]])
  .describe("dinheiro, cartaoCredito, cartaoDebito, zelle, venmo, cashApp, cheque ou outra.");

const round2 = (v: number) => Math.round(v * 100) / 100;

function resumoAtendimento(a: Awaited<ReturnType<typeof updateAtendimento>>) {
  const devido = round2(valorTotalDevido(a));
  return {
    id: a.id,
    data: a.data,
    status: a.status,
    servicos: a.servicos.map((s) => ({ nome: s.nomePt, valor: s.valor })),
    desconto: a.desconto,
    valorDevido: devido,
    valorRecebido: a.valorRecebido,
    gorjeta: a.gorjeta,
    saldoPendente: round2(saldoPendente(a)),
    formaPagamento: a.formaPagamento,
  };
}

export function registrarFerramentasGestao(server: McpServer) {
  server.registerTool(
    "editar_cliente",
    {
      title: "Editar cliente",
      description:
        "Altera o cadastro de uma cliente existente pelo id (de buscar_cliente): nome, apelido, telefone principal, observações, " +
        "aniversário (dia e mês juntos; ano opcional) e consentimento para mensagens automáticas. " +
        "Só os campos informados mudam. Não cria cadastro novo.",
      inputSchema: {
        clienteId: z.string().trim().min(1),
        nome: z.string().trim().min(1).max(120).optional(),
        nomePreferencia: z.string().trim().max(60).optional().describe("Apelido. Envie vazio para remover."),
        telefone: z.string().trim().max(30).optional().describe("Novo telefone principal."),
        observacoes: z.string().max(1000).optional().describe("Substitui as observações atuais."),
        aniversarioDia: z.number().int().min(1).max(31).optional().describe("Dia do aniversário (com o mês)."),
        aniversarioMes: z.number().int().min(1).max(12).optional().describe("Mês do aniversário (com o dia)."),
        aniversarioAno: z.number().int().min(1900).max(2100).optional().describe("Ano de nascimento (opcional)."),
        removerAniversario: z.boolean().optional().describe("true para apagar o aniversário cadastrado."),
        consentimentoWhatsapp: z.boolean().optional().describe("A cliente aceita (true) ou recusa (false) mensagens automáticas pelo WhatsApp."),
        consentimentoSms: z.boolean().optional().describe("A cliente aceita (true) ou recusa (false) SMS automáticos."),
      },
      annotations: { ...escrita, idempotentHint: true },
    },
    ({ clienteId, nome, nomePreferencia, telefone, observacoes, aniversarioDia, aniversarioMes, aniversarioAno, removerAniversario, consentimentoWhatsapp, consentimentoSms }) =>
      executar(async () => {
        const atual = await getClienteById(clienteId);
        if (!atual) throw new Error("Cliente não encontrada. Use buscar_cliente para obter o id.");
        if ((aniversarioDia === undefined) !== (aniversarioMes === undefined)) {
          throw new Error("Informe o dia e o mês do aniversário juntos.");
        }
        const aniversario = removerAniversario
          ? { aniversarioDia: null, aniversarioMes: null, aniversarioAno: null }
          : aniversarioDia !== undefined
            ? { aniversarioDia, aniversarioMes: aniversarioMes!, aniversarioAno: aniversarioAno ?? null }
            : aniversarioAno !== undefined
              ? { aniversarioAno }
              : {};
        const nomeFinal = nome ?? atual.nome;
        const contatoPrincipal =
          telefone === undefined
            ? atual.contatoPrincipal
            : atual.contatoPrincipal
              ? { ...atual.contatoPrincipal, telefone }
              : { nomeContato: nomeFinal, telefone, relacao: "propria" as const, idioma: "pt" as const, canalPreferido: "whatsapp" as const, receberLembretes: true };
        const cliente = await atualizarCliente({
          ...atual,
          nome: nomeFinal,
          nomePreferencia: nomePreferencia === undefined ? atual.nomePreferencia : nomePreferencia || null,
          contatoPrincipal,
          observacoesPt: observacoes ?? atual.observacoesPt,
          ...aniversario,
        });
        const consentimento =
          consentimentoWhatsapp !== undefined || consentimentoSms !== undefined
            ? await registrarConsentimento(cliente.id, { whatsapp: consentimentoWhatsapp, sms: consentimentoSms }, "informado por voz (MCP)")
            : null;
        invalidarCache();
        return {
          atualizada: true,
          id: cliente.id,
          nome: cliente.nome,
          nomePreferencia: cliente.nomePreferencia,
          telefone: cliente.contatoPrincipal?.telefone ?? null,
          observacoes: cliente.observacoesPt,
          aniversario: cliente.aniversarioDia ? { dia: cliente.aniversarioDia, mes: cliente.aniversarioMes, ano: cliente.aniversarioAno ?? null } : null,
          ...(consentimento
            ? { consentimentoWhatsapp: consentimento.consentimentoWhatsapp, consentimentoSms: consentimento.consentimentoSms, descadastrado: Boolean(consentimento.descadastradoEm) }
            : {}),
        };
      }),
  );

  server.registerTool(
    "alterar_status_cliente",
    {
      title: "Desativar ou reativar cliente",
      description:
        "Desativa (ativa=false) ou reativa (ativa=true) uma cliente. Não existe exclusão: desativar só tira a cliente das listas, " +
        "preservando histórico, atendimentos e pagamentos. Exige confirmacao=true, enviado somente depois que a usuária confirmar.",
      inputSchema: {
        clienteId: z.string().trim().min(1),
        ativa: z.boolean(),
        confirmacao: z.literal(true).describe("true somente após a usuária confirmar explicitamente."),
      },
      annotations: { ...escrita, destructiveHint: true, idempotentHint: true },
    },
    ({ clienteId, ativa }) =>
      executar(async () => {
        const atual = await prisma.cliente.findUnique({ where: { id: clienteId }, select: { status: true, nome: true } });
        if (!atual) throw new Error("Cliente não encontrada.");
        const desejado = ativa ? "ativa" : "inativa";
        if (atual.status !== desejado) {
          await alternarStatusCliente(clienteId);
          invalidarCache();
        }
        const futuros = ativa
          ? 0
          : await prisma.agendamento.count({
              where: { clienteId, data: { gte: hojeNoSalao().data }, status: { in: ["aguardando", "confirmado"] } },
            });
        return {
          id: clienteId,
          nome: atual.nome,
          status: desejado,
          alterado: atual.status !== desejado,
          agendamentosFuturosAtivos: futuros,
          aviso: futuros > 0 ? "A cliente ainda tem agendamentos futuros. Eles não foram cancelados." : null,
        };
      }),
  );

  server.registerTool(
    "editar_agendamento",
    {
      title: "Editar agendamento",
      description:
        "Altera serviço, duração (minutos), valor estimado e observações de um agendamento existente, sem cancelar. " +
        "Ao trocar o serviço sem informar duração ou valor, usa os do novo serviço. Para mudar data/horário use remarcar_agendamento. " +
        "Se mudar serviço ou duração de um agendamento confirmado, ele volta para 'aguardando'.",
      inputSchema: {
        agendamentoId: z.string().trim().min(1),
        servicoId: z.string().trim().min(1).optional().describe("Novo serviço (de listar_servicos)."),
        duracaoMin: z.number().int().min(5).max(720).optional(),
        valorEstimado: z.number().min(0).max(100000).optional(),
        observacoes: z.string().max(1000).optional().describe("Substitui as observações atuais."),
      },
      annotations: { ...escrita, idempotentHint: true },
    },
    ({ agendamentoId, servicoId, duracaoMin, valorEstimado, observacoes }) =>
      executar(async () => {
        if ([servicoId, duracaoMin, valorEstimado, observacoes].every((v) => v === undefined)) {
          throw new Error("Informe ao menos um campo para alterar.");
        }
        const row = await prisma.agendamento.findUnique({ where: { id: agendamentoId } });
        if (!row) throw new Error("Agendamento não encontrado.");
        const atual = mapAgendamentoRow(row);
        const trocouServico = servicoId !== undefined && servicoId !== atual.servicoId;
        const servico = trocouServico
          ? await prisma.servico.findUnique({ where: { id: servicoId }, select: { precoPadrao: true, duracaoPadraoMin: true } })
          : null;
        if (trocouServico && !servico) throw new Error("Serviço não encontrado. Use listar_servicos.");
        const duracao = duracaoMin ?? servico?.duracaoPadraoMin ?? atual.fimMin - atual.inicioMin;
        await atualizarAgendamento({
          ...atual,
          servicoId: servicoId ?? atual.servicoId,
          fimMin: atual.inicioMin + duracao,
          valorEstimado: valorEstimado ?? servico?.precoPadrao ?? atual.valorEstimado,
          observacoesPt: observacoes ?? atual.observacoesPt,
        });
        invalidarCache();
        return { atualizado: true, agendamento: await resumoAgendamento(agendamentoId) };
      }),
  );

  server.registerTool(
    "concluir_atendimento",
    {
      title: "Concluir atendimento",
      description:
        "Fecha o atendimento de um agendamento: registra os serviços realizados com valores finais, desconto, valor recebido, " +
        "forma de pagamento e gorjeta. Se o recebido for menor que o devido, o restante fica como valor pendente. " +
        "Sem 'servicos', usa o serviço e o valor do agendamento. Use cortesia=true para não cobrar.",
      inputSchema: {
        agendamentoId: z.string().trim().min(1).describe("Id do agendamento (de consultar_agenda_do_dia)."),
        servicos: z
          .array(
            z.object({
              servicoId: z.string().trim().min(1).optional().describe("Id do catálogo (de listar_servicos)."),
              nome: z.string().trim().min(1).max(120).optional().describe("Nome, se não for do catálogo."),
              valor: z.number().min(0).max(100000).describe("Valor final cobrado por este serviço."),
            }),
          )
          .min(1)
          .max(10)
          .optional(),
        desconto: z.number().min(0).max(100000).optional(),
        valorRecebido: z.number().min(0).max(100000).describe("Quanto a cliente pagou pelos serviços agora (sem gorjeta). 0 se ficou tudo pendente."),
        formaPagamento: formaPagamento.optional().describe("Obrigatória se houve pagamento ou gorjeta."),
        gorjeta: z.number().min(0).max(10000).default(0),
        horarioFim: horario.optional().describe("Horário real de término, HH:MM. Padrão: fim do agendamento."),
        cortesia: z.boolean().default(false),
      },
      annotations: escrita,
    },
    ({ agendamentoId, servicos, desconto, valorRecebido, formaPagamento: forma, gorjeta, horarioFim, cortesia }) =>
      executar(async () => {
        if ((valorRecebido > 0 || gorjeta > 0) && !forma) throw new Error("Informe a forma de pagamento.");
        if (cortesia && valorRecebido > 0) throw new Error("Cortesia não pode ter valor recebido.");
        const agendamento = await prisma.agendamento.findUnique({ where: { id: agendamentoId } });
        if (!agendamento) throw new Error("Agendamento não encontrado.");

        const { atendimento: aberto } = await iniciarAtendimentoDoAgendamento(agendamentoId);
        if (aberto.status !== "emAndamento") {
          throw new Error(`Este agendamento já tem atendimento concluído (${aberto.id}, ${aberto.status}). Use registrar_pagamento_pendente para receber saldo.`);
        }

        let atendimento = aberto;
        if (servicos || desconto !== undefined) {
          const ids = (servicos ?? []).map((s) => s.servicoId).filter((id): id is string => !!id);
          const catalogo = new Map(
            (await prisma.servico.findMany({ where: { id: { in: ids } }, select: { id: true, nomePt: true, nomeEn: true } })).map((s) => [s.id, s]),
          );
          const novosServicos = servicos
            ? servicos.map((s) => {
                const item = s.servicoId ? catalogo.get(s.servicoId) : undefined;
                if (s.servicoId && !item) throw new Error(`Serviço ${s.servicoId} não encontrado. Use listar_servicos.`);
                if (!item && !s.nome) throw new Error("Informe servicoId ou nome de cada serviço.");
                return { servicoId: item?.id ?? null, nomePt: item?.nomePt ?? s.nome!, nomeEn: item?.nomeEn ?? s.nome ?? "", valor: s.valor };
              })
            : atendimento.servicos;
          atendimento = await updateAtendimento({ ...atendimento, servicos: novosServicos, desconto: desconto ?? atendimento.desconto });
        }

        const fimMin = horarioFim ? minutos(horarioFim) : agendamento.fimMin;
        const duracaoMin = Math.max(fimMin - agendamento.inicioMin, 0);
        const { atendimento: concluido } = await concluirAtendimento(atendimento.id, {
          horarioFim: formatMinutesAsTime(fimMin),
          duracaoMin,
          valorRecebido: cortesia ? 0 : valorRecebido,
          gorjeta,
          formaPagamento: forma ?? null,
          status: cortesia ? "finalizadoCortesia" : "finalizadoPago",
        });
        invalidarCache();
        return { concluido: true, moeda: "USD", atendimento: resumoAtendimento(concluido) };
      }),
  );

  server.registerTool(
    "registrar_pagamento_pendente",
    {
      title: "Receber valor pendente",
      description:
        "Registra um pagamento de saldo pendente (ou gorjeta posterior) de um atendimento já concluído. " +
        "Use listar_valores_pendentes para achar o atendimentoId. Não aceita valor maior que o saldo.",
      inputSchema: {
        atendimentoId: z.string().trim().min(1),
        valor: z.number().min(0).max(100000).describe("Valor recebido do saldo (sem gorjeta)."),
        gorjeta: z.number().min(0).max(10000).default(0),
        formaPagamento,
        data: z.iso.date().optional().describe("Data do recebimento AAAA-MM-DD. Padrão: hoje."),
      },
      annotations: escrita,
    },
    ({ atendimentoId, valor, gorjeta, formaPagamento: forma, data }) =>
      executar(async () => {
        const atendimento = await registrarPagamentoAdicional(atendimentoId, {
          valor,
          gorjeta,
          formaPagamento: forma,
          dataPagamento: isoToMMDDYYYY(data ?? hojeNoSalao().data),
        });
        invalidarCache();
        return { registrado: true, moeda: "USD", atendimento: resumoAtendimento(atendimento) };
      }),
  );
}
