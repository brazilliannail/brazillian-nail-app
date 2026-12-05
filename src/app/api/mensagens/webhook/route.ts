import { assinaturaTelnyxValida } from "@/lib/mensageria/assinatura";
import { processarEventoTelnyx } from "@/lib/mensageria/respostas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Webhook da Telnyx (status de entrega, custo e respostas das clientes). Sem TELNYX_PUBLIC_KEY
 * configurada, recusa tudo (503): nenhum evento é aceito sem assinatura válida.
 */
export async function POST(request: Request) {
  const chave = process.env.TELNYX_PUBLIC_KEY;
  if (!chave) return Response.json({ erro: "Webhook não configurado." }, { status: 503 });
  const corpo = await request.text();
  const valido = assinaturaTelnyxValida(
    corpo,
    request.headers.get("telnyx-signature-ed25519"),
    request.headers.get("telnyx-timestamp"),
    chave,
  );
  if (!valido) return Response.json({ erro: "Assinatura inválida." }, { status: 401 });
  let evento: unknown;
  try {
    evento = JSON.parse(corpo);
  } catch {
    return Response.json({ erro: "JSON inválido." }, { status: 400 });
  }
  try {
    const resultado = await processarEventoTelnyx(evento);
    return Response.json({ ok: true, resultado });
  } catch (e) {
    console.error("[mensageria] erro no webhook:", e);
    // 200 evita reenvios em loop de um evento que sempre falharia; o erro fica no log.
    return Response.json({ ok: false });
  }
}
