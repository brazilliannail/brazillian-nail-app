/**
 * Tarifas usadas para ESTIMAR o custo de cada envio (o custo real vem do webhook da Telnyx,
 * quando informado). Valores em milionésimos de dólar (micro-US$): US$ 0,0034 = 3400.
 *
 * Fontes (conferidas em 05/12/2026):
 * - Meta, América do Norte: utilidade US$ 0,0034 por mensagem entregue; atendimento (resposta
 *   livre dentro da janela de 24h) com 1.000 grátis/mês por número, depois US$ 0,0034.
 * - Telnyx WhatsApp: taxa de plataforma US$ 0,004 por mensagem, sem mensalidade.
 * - Telnyx SMS (número local/10DLC): US$ 0,004 por segmento + taxa da operadora (até US$ 0,0045
 *   na AT&T/T-Mobile/Verizon; usamos o teto para não subestimar).
 * Revisar se as tabelas mudarem; o painel mostra estimado e real lado a lado.
 */
export const TARIFAS_MICRO = {
  metaUtilidade: 3400,
  metaAtendimento: 0,
  telnyxWhatsapp: 4000,
  telnyxSmsSegmento: 4000,
  operadoraSmsSegmento: 4500,
} as const;

/** 1 centavo de dólar = 10.000 micro-US$. */
export const MICRO_POR_CENTAVO = 10_000;

const GSM7 =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM7_ESTENDIDO = "^{}\\[~]|€";

/** Quantos segmentos um SMS ocupa. Acentos como "ã", "ç" ou "ó" e emojis forçam UCS-2
 * (70 caracteres por segmento, 67 quando dividido), o que encarece SMS em português. */
export function segmentosSms(texto: string) {
  let unidadesGsm = 0;
  let gsm = true;
  for (const ch of texto) {
    if (GSM7.includes(ch)) unidadesGsm += 1;
    else if (GSM7_ESTENDIDO.includes(ch)) unidadesGsm += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (gsm) return unidadesGsm <= 160 ? 1 : Math.ceil(unidadesGsm / 153);
  const unidades = texto.length; // UTF-16: emoji conta 2, como no UCS-2
  return unidades <= 70 ? 1 : Math.ceil(unidades / 67);
}

export type FormaEnvio = "whatsapp_template" | "whatsapp_texto" | "sms";

export function estimarCustoMicro(forma: FormaEnvio, texto: string) {
  if (forma === "whatsapp_template") return TARIFAS_MICRO.metaUtilidade + TARIFAS_MICRO.telnyxWhatsapp;
  if (forma === "whatsapp_texto") return TARIFAS_MICRO.metaAtendimento + TARIFAS_MICRO.telnyxWhatsapp;
  return segmentosSms(texto) * (TARIFAS_MICRO.telnyxSmsSegmento + TARIFAS_MICRO.operadoraSmsSegmento);
}

/** Micro-US$ → US$ com 4 casas (para exibir). */
export function microParaDolar(micro: number) {
  return Math.round(micro / 100) / 10_000;
}
