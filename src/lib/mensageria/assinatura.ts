import { createPublicKey, verify } from "node:crypto";

/** Prefixo DER (SPKI) de uma chave pública Ed25519; a Telnyx entrega só os 32 bytes em base64. */
const PREFIXO_SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");
const TOLERANCIA_S = 300;

/**
 * Valida a assinatura de um webhook da Telnyx: Ed25519 sobre `${timestamp}|${corpoBruto}`, com os
 * cabeçalhos `telnyx-signature-ed25519` (base64) e `telnyx-timestamp` (segundos). Rejeita eventos
 * com mais de 5 minutos de diferença (proteção contra repetição).
 */
export function assinaturaTelnyxValida(
  corpoBruto: string,
  assinatura: string | null,
  timestamp: string | null,
  chavePublicaBase64: string,
  agoraMs = Date.now(),
) {
  if (!assinatura || !timestamp || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(agoraMs / 1000 - Number(timestamp)) > TOLERANCIA_S) return false;
  try {
    const bruta = Buffer.from(chavePublicaBase64, "base64");
    const der = bruta.length === 32 ? Buffer.concat([PREFIXO_SPKI_ED25519, bruta]) : bruta;
    const chave = createPublicKey({ key: der, format: "der", type: "spki" });
    return verify(null, Buffer.from(`${timestamp}|${corpoBruto}`), chave, Buffer.from(assinatura, "base64"));
  } catch {
    return false;
  }
}
