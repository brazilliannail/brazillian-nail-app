import { NextRequest, NextResponse } from "next/server";
import { requireRosangela } from "@/lib/auth/authorization";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Consulta inicial, somente leitura, para a agenda.
 * Usa a sessão autenticada do aplicativo; NÃO é ainda um endpoint OAuth
 * acessível diretamente pelo ChatGPT.
 */
export async function GET(request: NextRequest) {
  try {
    await requireRosangela();
  } catch {
    return NextResponse.json({ erro: "Acesso não autorizado." }, { status: 401 });
  }

  const data = request.nextUrl.searchParams.get("data");
  if (!data || !/^\d{4}-\d{2}-\d{2}$/.test(data) || Number.isNaN(Date.parse(data)) || new Date(data).toISOString().slice(0, 10) !== data) {
    return NextResponse.json({ erro: "Informe data válida no formato YYYY-MM-DD." }, { status: 400 });
  }

  try {
    const agendamentos = await prisma.agendamento.findMany({
      where: { data },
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

    return NextResponse.json(
      {
        data,
        fusoHorario: "America/New_York",
        total: agendamentos.length,
        agendamentos: agendamentos.map((a) => ({
          id: a.id,
          inicioMin: a.inicioMin,
          fimMin: a.fimMin,
          status: a.status,
          cliente: a.cliente.nomePreferencia || a.cliente.nome,
          servico: a.servico?.nomePt ?? null,
        })),
      },
      { headers: { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" } },
    );
  } catch {
    return NextResponse.json({ erro: "Não foi possível consultar a agenda." }, { status: 500 });
  }
}
