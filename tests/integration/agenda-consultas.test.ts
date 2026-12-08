import { expect, it, vi } from "vitest";
import { consultarAgendaDoDia, consultarHorariosLivres } from "@/lib/agenda-consultas";
import { prisma } from "@/lib/db";
import { criarClienteTeste } from "../helpers/ledger-fixtures";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

it("consulta a agenda e calcula disponibilidade com a duração pedida e o horário local", async () => {
  const data = "2027-06-01";
  const cliente = await criarClienteTeste();
  await prisma.cliente.update({
    where: { id: cliente.id },
    data: { nome: "Maria Silva", nomePreferencia: "Mari" },
  });
  await prisma.agendamento.createMany({
    data: [
      { id: "AGD-009901", numeroSequencial: 9901, clienteId: cliente.id, data, inicioMin: 600, fimMin: 660 },
      { id: "AGD-009902", numeroSequencial: 9902, clienteId: cliente.id, data, inicioMin: 660, fimMin: 720, status: "cancelado" },
    ],
  });

  const agenda = await consultarAgendaDoDia(data, "MARI");
  expect(agenda.map((item) => item.id)).toEqual(["AGD-009901"]);
  expect(await consultarAgendaDoDia(data, "Joana")).toEqual([]);

  const disponibilidade = await consultarHorariosLivres(data, 60, new Date("2027-06-01T13:01:00Z"));
  expect(disponibilidade.horarios.slice(0, 2)).toEqual([
    { inicioMin: 660, fimMin: 720 },
    { inicioMin: 675, fimMin: 735 },
  ]);
  await prisma.configuracao.updateMany({ data: { agendaDiasFuncionamento: JSON.stringify(["seg", "ter", "qua", "qui", "sex", "sab"]) } });
  expect(await consultarHorariosLivres("2027-06-06", 60, new Date("2027-06-01T13:01:00Z")))
    .toMatchObject({ diaDeFuncionamento: false, horarios: [] });
  await expect(consultarAgendaDoDia("2027-02-30")).rejects.toThrow("data válida");
});
