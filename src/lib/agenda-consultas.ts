import { SLOT_MIN } from "@/lib/agenda-mock";
import { diaSemanaDeData, expedienteDeConfiguracoes } from "@/lib/configuracoes-mock";
import { getConfiguracoes } from "@/lib/configuracoes-repo";
import { formatDateISO, parseDateISO } from "@/lib/date";
import { prisma } from "@/lib/db";
import { encontrarPrimeiroHorarioLivre } from "@/lib/proximos-retornos";

const horarioDoSalao = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function validarData(data: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || formatDateISO(parseDateISO(data)) !== data) {
    throw new Error("Informe uma data válida no formato AAAA-MM-DD.");
  }
}

/** Consultas internas. O chamador deve autorizar o acesso à agenda antes de executá-las. */
export async function consultarHorariosLivres(data: string, duracaoMin?: number, agora = new Date()) {
  validarData(data);
  const { agenda } = await getConfiguracoes();
  const expediente = expedienteDeConfiguracoes(agenda);
  const duracao = duracaoMin ?? agenda.duracaoPadraoMinutos;
  if (!Number.isInteger(duracao) || duracao <= 0 || duracao > 1440) {
    throw new Error("Informe uma duração válida em minutos.");
  }

  const [hoje, horario] = horarioDoSalao.format(agora).split(" ");
  const [hora, minuto, segundo] = horario.split(":").map(Number);
  const diaDeFuncionamento = expediente.diasFuncionamento.includes(diaSemanaDeData(parseDateISO(data)));
  const horarios: { inicioMin: number; fimMin: number }[] = [];
  const resultado = { data, duracaoMin: duracao, diaDeFuncionamento, horarios };
  if (!diaDeFuncionamento || data < hoje) return resultado;

  const ocupados = await prisma.agendamento.findMany({
    where: { data, status: { not: "cancelado" } },
    select: { inicioMin: true, fimMin: true },
  });
  const minutoAtual = hora * 60 + minuto + Number(segundo > 0 || agora.getMilliseconds() > 0);
  const primeiroCandidato = data === hoje
    ? expediente.inicioMin + Math.max(0, Math.ceil((minutoAtual - expediente.inicioMin) / SLOT_MIN)) * SLOT_MIN
    : expediente.inicioMin;
  let inicio = encontrarPrimeiroHorarioLivre(primeiroCandidato, duracao, expediente, ocupados);
  while (inicio !== null) {
    horarios.push({ inicioMin: inicio, fimMin: inicio + duracao });
    inicio = encontrarPrimeiroHorarioLivre(inicio + SLOT_MIN, duracao, expediente, ocupados);
  }
  return resultado;
}

export async function consultarAgendaDoDia(data: string, nomeCliente?: string) {
  validarData(data);
  const nome = nomeCliente?.trim();
  if (nomeCliente !== undefined && !nome) throw new Error("Informe o nome da cliente.");

  return prisma.agendamento.findMany({
    where: {
      data,
      status: { not: "cancelado" },
      ...(nome && {
        cliente: {
          OR: [
            { nome: { contains: nome, mode: "insensitive" } },
            { nomePreferencia: { contains: nome, mode: "insensitive" } },
          ],
        },
      }),
    },
    orderBy: [{ inicioMin: "asc" }, { id: "asc" }],
    select: {
      id: true,
      inicioMin: true,
      fimMin: true,
      status: true,
      cliente: { select: { nome: true, nomePreferencia: true } },
      servico: { select: { nomePt: true } },
    },
  });
}
