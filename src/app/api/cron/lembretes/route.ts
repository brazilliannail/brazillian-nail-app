import { timingSafeEqual } from "node:crypto";
import { enviarLembretesDoDiaSeguinte } from "@/lib/mensageria/automacoes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function autorizado(request: Request, segredo: string) {
  const recebido = Buffer.from(request.headers.get("authorization") ?? "");
  const esperado = Buffer.from(`Bearer ${segredo}`);
  return recebido.length === esperado.length && timingSafeEqual(recebido, esperado);
}

/**
 * Rotina diária (Vercel Cron, vercel.json): lembretes dos agendamentos do dia seguinte.
 * Exige CRON_SECRET (a Vercel envia "Authorization: Bearer <CRON_SECRET>"). Com a mensageria
 * desligada ou a automação desligada, não envia nada.
 */
export async function GET(request: Request) {
  const segredo = process.env.CRON_SECRET;
  if (!segredo) return Response.json({ erro: "CRON_SECRET não configurado." }, { status: 503 });
  if (!autorizado(request, segredo)) return Response.json({ erro: "Não autorizado." }, { status: 401 });
  const resumo = await enviarLembretesDoDiaSeguinte();
  return Response.json({ ok: true, resumo });
}
