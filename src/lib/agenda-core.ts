/**
 * Regras de negócio sem autorização própria, extraídas de "agenda-actions.ts". Ficam fora do arquivo
 * "use server" porque tudo o que ele exporta vira Server Action chamável pelo navegador. Só pode
 * ser chamado por quem já autorizou: a Server Action (requireRosangela) ou o MCP (token OAuth).
 */
import { prisma } from "@/lib/db";
import { mapAgendamentoRow } from "@/lib/agenda-repo";
import { type AgendaAppointment } from "@/lib/agenda-mock";
import type { StatusKey } from "@/lib/mock-data";
import { mmddyyyyToISO, parseDateISO } from "@/lib/date";
import { getConfiguracoes } from "@/lib/configuracoes-repo";
import { expedienteDeConfiguracoes, diaSemanaDeData, type Expediente } from "@/lib/configuracoes-mock";
import { sincronizarOrigensDoAgendamento } from "@/lib/proximos-retornos-sync";
import { notificarEventoAgendamento } from "@/lib/mensageria/automacoes";

/** Próximo id de agendamento, a partir de `numero_sequencial` (coluna indexada e única — mesmo
 * padrão usado por `clientes`). Substitui a varredura completa da tabela + regex usada antes. */
async function nextAgendamentoId(): Promise<{ id: string; numeroSequencial: number }> {
  const agregado = await prisma.agendamento.aggregate({ _max: { numeroSequencial: true } });
  const numeroSequencial = (agregado._max.numeroSequencial ?? 0) + 1;
  return { id: `AGD-${String(numeroSequencial).padStart(6, "0")}`, numeroSequencial };
}

function validarHorario(inicioMin: number, fimMin: number, expediente: Expediente) {
  if (inicioMin >= fimMin) {
    throw new Error("O horário de início deve ser anterior ao horário de término.");
  }
  if (inicioMin < expediente.inicioMin || fimMin > expediente.fimMin) {
    throw new Error("O horário deve estar dentro do expediente.");
  }
}

/** Rejeita datas fora dos dias de funcionamento configurados (ex.: domingo, se não estiver
 * marcado em Configurações → Agenda → Dias de funcionamento). */
function validarDiaFuncionamento(dataIso: string, expediente: Expediente) {
  const dia = diaSemanaDeData(parseDateISO(dataIso));
  if (!expediente.diasFuncionamento.includes(dia)) {
    throw new Error("Este dia da semana está fora do expediente configurado.");
  }
}

async function existeConflito(
  dataIso: string,
  inicioMin: number,
  fimMin: number,
  excluirId?: string,
): Promise<boolean> {
  const conflitos = await prisma.agendamento.findMany({
    where: {
      data: dataIso,
      status: { not: "cancelado" },
      id: excluirId ? { not: excluirId } : undefined,
      inicioMin: { lt: fimMin },
      fimMin: { gt: inicioMin },
    },
    select: { id: true },
  });
  return conflitos.length > 0;
}

/** Cria um agendamento novo no banco SQLite via Prisma, validando expediente (horário + dia de
 * funcionamento, de Configurações) e conflito de horário (se `agendaBloqueioConflito` estiver
 * ativo). */
export async function criarAgendamento(dados: Omit<AgendaAppointment, "id">): Promise<AgendaAppointment> {
  if (dados.clienteId.trim() === "") {
    throw new Error("Selecione uma cliente.");
  }

  const configuracoes = await getConfiguracoes();
  const expediente = expedienteDeConfiguracoes(configuracoes.agenda);
  validarHorario(dados.inicioMin, dados.fimMin, expediente);

  const dataIso = mmddyyyyToISO(dados.data);
  validarDiaFuncionamento(dataIso, expediente);

  if (configuracoes.agenda.bloqueioConflitoHorario && (await existeConflito(dataIso, dados.inicioMin, dados.fimMin))) {
    throw new Error("Já existe um agendamento nesse horário.");
  }

  const { id, numeroSequencial } = await nextAgendamentoId();

  const row = await prisma.agendamento.create({
    data: {
      id,
      numeroSequencial,
      clienteId: dados.clienteId,
      servicoId: dados.servicoId,
      data: dataIso,
      inicioMin: dados.inicioMin,
      fimMin: dados.fimMin,
      status: dados.status,
      valorEstimado: dados.valorEstimado,
      observacoesPt: dados.observacoesPt.trim(),
      observacoesEn: dados.observacoesEn.trim(),
    },
  });

  // Mensagem automática (só sai se a mensageria e esta automação estiverem ligadas).
  if (row.status === "aguardando" || row.status === "confirmado") {
    await notificarEventoAgendamento("confirmacao_agendamento", row.id);
  }

  return mapAgendamentoRow(row);
}

/** Atualiza os dados de um agendamento existente, validando expediente (horário + dia de
 * funcionamento, de Configurações) e conflito de horário (se `agendaBloqueioConflito` estiver
 * ativo). */
export async function atualizarAgendamento(agendamento: AgendaAppointment): Promise<AgendaAppointment> {
  if (agendamento.clienteId.trim() === "") {
    throw new Error("Selecione uma cliente.");
  }

  const configuracoes = await getConfiguracoes();
  const expediente = expedienteDeConfiguracoes(configuracoes.agenda);
  validarHorario(agendamento.inicioMin, agendamento.fimMin, expediente);

  const existente = await prisma.agendamento.findUnique({ where: { id: agendamento.id } });
  if (!existente) {
    throw new Error("Agendamento não encontrado.");
  }

  const dataIso = mmddyyyyToISO(agendamento.data);
  validarDiaFuncionamento(dataIso, expediente);

  // Uma confirmação vale apenas para a data, a janela de horário e o serviço que a cliente
  // aceitou. Se qualquer um desses dados mudar, o agendamento precisa ser confirmado novamente.
  // Alterações administrativas (valor, cliente ou observações) não invalidam a confirmação.
  const exigeReconfirmacao =
    existente.status === "confirmado" &&
    (existente.data !== dataIso ||
      existente.inicioMin !== agendamento.inicioMin ||
      existente.fimMin !== agendamento.fimMin ||
      existente.servicoId !== agendamento.servicoId);

  if (
    configuracoes.agenda.bloqueioConflitoHorario &&
    (await existeConflito(dataIso, agendamento.inicioMin, agendamento.fimMin, agendamento.id))
  ) {
    throw new Error("Já existe um agendamento nesse horário.");
  }

  const row = await prisma.agendamento.update({
    where: { id: agendamento.id },
    data: {
      clienteId: agendamento.clienteId,
      servicoId: agendamento.servicoId,
      data: dataIso,
      inicioMin: agendamento.inicioMin,
      fimMin: agendamento.fimMin,
      status: exigeReconfirmacao ? "aguardando" : existente.status,
      valorEstimado: agendamento.valorEstimado,
      observacoesPt: agendamento.observacoesPt.trim(),
      observacoesEn: agendamento.observacoesEn.trim(),
    },
  });

  await sincronizarOrigensDoAgendamento(prisma, row.id);

  if (
    (existente.data !== dataIso || existente.inicioMin !== agendamento.inicioMin) &&
    (row.status === "aguardando" || row.status === "confirmado")
  ) {
    await notificarEventoAgendamento("aviso_remarcacao", row.id);
  }

  return mapAgendamentoRow(row);
}

/**
 * Transições de status permitidas por esta action, refletindo exatamente o que a UI da Agenda
 * expõe (`AgendaDetailsPanel`): aguardando → confirmado/cancelado/naoCompareceu, confirmado →
 * cancelado/naoCompareceu. "emAtendimento" e "concluido" nunca são setados por aqui — nascem da
 * sincronização feita por `atendimentos-actions.ts` ao iniciar/concluir/cancelar um atendimento.
 * Estados terminais (concluido, cancelado, naoCompareceu) não têm transição de saída aqui.
 */
const TRANSICOES_STATUS_AGENDAMENTO: Partial<Record<StatusKey, StatusKey[]>> = {
  aguardando: ["confirmado", "cancelado", "naoCompareceu"],
  confirmado: ["cancelado", "naoCompareceu"],
};

/** Altera apenas o status de um agendamento (confirmar, cancelar, marcar não compareceu). */
export async function atualizarStatusAgendamento(id: string, status: StatusKey): Promise<AgendaAppointment> {
  const existente = await prisma.agendamento.findUnique({ where: { id } });
  if (!existente) {
    throw new Error("Agendamento não encontrado.");
  }

  const permitido = TRANSICOES_STATUS_AGENDAMENTO[existente.status as StatusKey]?.includes(status) ?? false;
  if (!permitido) {
    throw new Error(`Não é possível mudar o status de "${existente.status}" para "${status}".`);
  }

  const row = await prisma.agendamento.update({ where: { id }, data: { status } });
  await sincronizarOrigensDoAgendamento(prisma, row.id);
  if (status === "cancelado") await notificarEventoAgendamento("aviso_cancelamento", row.id);
  return mapAgendamentoRow(row);
}

/**
 * Status de origem a partir dos quais reagendar é permitido (PROJECT_STATUS.md §13 item 1):
 * `aguardando` mantém o status; `confirmado` volta para `aguardando`, pois a nova data/janela
 * ainda não foi confirmada pela cliente; `cancelado` também é reativado para `aguardando` ao
 * reagendar ("reativar e reagendar"). `emAtendimento`/`concluido` nunca reagendam por aqui —
 * já têm um Atendimento formal vinculado. `naoCompareceu` também fica de fora: reaproveitar o
 * mesmo registro apagaria o histórico da falta; a UI deve levar à criação de um novo agendamento.
 */
const STATUS_REAGENDAVEIS = new Set<StatusKey>(["aguardando", "confirmado", "cancelado"]);

/** Reagenda um agendamento existente para nova data/horário, validando expediente (horário + dia
 * de funcionamento, de Configurações), conflito de horário (se `agendaBloqueioConflito` estiver
 * ativo) e status de origem. Reativa `cancelado` e exige reconfirmação de `confirmado`. */
export async function reagendarAgendamento(
  id: string,
  novaData: string,
  novoInicioMin: number,
  novoFimMin: number,
): Promise<AgendaAppointment> {
  const configuracoes = await getConfiguracoes();
  const expediente = expedienteDeConfiguracoes(configuracoes.agenda);
  validarHorario(novoInicioMin, novoFimMin, expediente);

  const existente = await prisma.agendamento.findUnique({ where: { id } });
  if (!existente) {
    throw new Error("Agendamento não encontrado.");
  }

  if (!STATUS_REAGENDAVEIS.has(existente.status as StatusKey)) {
    throw new Error(`Não é possível reagendar um agendamento com status "${existente.status}".`);
  }

  const dataIso = mmddyyyyToISO(novaData);
  validarDiaFuncionamento(dataIso, expediente);

  if (
    configuracoes.agenda.bloqueioConflitoHorario &&
    (await existeConflito(dataIso, novoInicioMin, novoFimMin, id))
) {
    throw new Error("Já existe um agendamento nesse horário.");
  }

  const row = await prisma.agendamento.update({
    where: { id },
    data: {
      data: dataIso,
      inicioMin: novoInicioMin,
      fimMin: novoFimMin,
      status: "aguardando",
    },
  });

  await sincronizarOrigensDoAgendamento(prisma, row.id);

  if (existente.data !== dataIso || existente.inicioMin !== novoInicioMin || existente.status === "cancelado") {
    await notificarEventoAgendamento("aviso_remarcacao", row.id);
  }

  return mapAgendamentoRow(row);
}
