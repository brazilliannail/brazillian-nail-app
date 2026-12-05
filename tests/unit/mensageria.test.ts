import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { assinaturaTelnyxValida } from "@/lib/mensageria/assinatura";
import { estimarCustoMicro, microParaDolar, segmentosSms } from "@/lib/mensageria/custos";
import { formatarData, formatarHorario, renderizar } from "@/lib/mensageria/automacoes";
import { paraE164 } from "@/lib/mensageria/provedor";
import { interpretarResposta } from "@/lib/mensageria/respostas";
import { intervaloDoMes, meiaNoiteNoSalao, mesNoSalao, somarDias } from "@/lib/mensageria/tempo";
import { dataDoAniversario, mensagemAniversario, nomeParaMensagem } from "@/lib/aniversarios-core";

describe("custos", () => {
  it("conta segmentos de SMS em GSM-7 e em UCS-2 (acentos)", () => {
    expect(segmentosSms("Hi Ana! See you tomorrow at 2:00 PM.")).toBe(1);
    expect(segmentosSms("a".repeat(160))).toBe(1);
    expect(segmentosSms("a".repeat(161))).toBe(2);
    expect(segmentosSms("ã".repeat(70))).toBe(1);
    expect(segmentosSms("ã".repeat(71))).toBe(2);
    expect(segmentosSms("Olá, até amanhã!")).toBe(1);
  });
  it("estima WhatsApp (Meta + Telnyx) e SMS por segmento", () => {
    expect(estimarCustoMicro("whatsapp_template", "x")).toBe(7400);
    expect(estimarCustoMicro("whatsapp_texto", "x")).toBe(4000);
    expect(estimarCustoMicro("sms", "a".repeat(161))).toBe(17000);
    expect(microParaDolar(7400)).toBe(0.0074);
  });
});

describe("tempo no fuso do salão", () => {
  it("calcula meia-noite e meses com horário de verão", () => {
    expect(meiaNoiteNoSalao("2026-12-05").toISOString()).toBe("2026-12-05T05:00:00.000Z");
    expect(meiaNoiteNoSalao("2026-07-01").toISOString()).toBe("2026-07-01T04:00:00.000Z");
    expect(intervaloDoMes("2026-03")).toEqual({ inicio: new Date("2026-03-01T05:00:00Z"), fim: new Date("2026-04-01T04:00:00Z") });
    expect(intervaloDoMes("2026-12").fim.toISOString()).toBe("2027-01-01T05:00:00.000Z");
    expect(mesNoSalao(new Date("2027-01-01T03:00:00Z"))).toBe("2026-12");
    expect(somarDias("2028-02-28", 1)).toBe("2028-02-29");
    expect(() => intervaloDoMes("2026-13")).toThrow();
  });
});

describe("textos", () => {
  it("formata data, horário e placeholders", () => {
    expect(formatarData("2026-12-05", "pt")).toBe("sábado, 05/12");
    expect(formatarData("2026-12-05", "en")).toBe("Saturday, 12/05");
    expect(formatarHorario(14 * 60 + 30)).toBe("2:30 PM");
    expect(formatarHorario(0)).toBe("12:00 AM");
    expect(renderizar("Oi {nome}, {data} {horario} {desconhecido}", { nome: "Ana", data: "d", horario: "h", servico: "s", endereco: "e", negocio: "n" })).toBe("Oi Ana, d h {desconhecido}");
    expect(nomeParaMensagem("Maria da Silva", null)).toBe("Maria");
    expect(nomeParaMensagem("Maria da Silva", "Mari Lu")).toBe("Mari");
    expect(mensagemAniversario("en", "Ana")).toMatch(/^Happy birthday/);
    expect(dataDoAniversario(2027, 2, 29)).toBe("2027-02-28");
    expect(dataDoAniversario(2028, 2, 29)).toBe("2028-02-29");
  });
  it("normaliza telefones para +E.164", () => {
    expect(paraE164("(508) 555-0101")).toBe("+15085550101");
    expect(paraE164("+1 508 555 0101")).toBe("+15085550101");
    expect(paraE164("+55 11 91234-5678")).toBe("+5511912345678");
    expect(paraE164("12345")).toBeNull();
  });
});

describe("respostas das clientes", () => {
  it("entende confirmação, cancelamento e descadastro", () => {
    for (const t of ["1", "Sim", "SIM!", "confirmo", "Yes", "ok"]) expect(interpretarResposta(t)).toBe("confirmar");
    for (const t of ["2", "Cancelar", "não", "cancel"]) expect(interpretarResposta(t)).toBe("cancelar");
    for (const t of ["STOP", "Parar", "sair"]) expect(interpretarResposta(t)).toBe("descadastrar");
    expect(interpretarResposta("START")).toBe("reativar");
    expect(interpretarResposta("Posso levar minha filha?")).toBeNull();
    expect(interpretarResposta(undefined, "CONFIRMAR")).toBe("confirmar");
    expect(interpretarResposta("Cancel", "CANCELAR")).toBe("cancelar");
  });
});

describe("assinatura do webhook", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const chave = (publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(12).toString("base64");
  it("aceita só Ed25519 válido e recente", () => {
    const corpo = '{"a":1}';
    const ts = "1765000000";
    const agora = 1765000000 * 1000;
    const assinatura = sign(null, Buffer.from(`${ts}|${corpo}`), privateKey).toString("base64");
    expect(assinaturaTelnyxValida(corpo, assinatura, ts, chave, agora)).toBe(true);
    expect(assinaturaTelnyxValida('{"a":2}', assinatura, ts, chave, agora)).toBe(false);
    expect(assinaturaTelnyxValida(corpo, assinatura, ts, chave, agora + 301_000)).toBe(false);
    expect(assinaturaTelnyxValida(corpo, null, ts, chave, agora)).toBe(false);
    expect(assinaturaTelnyxValida(corpo, assinatura, ts, "lixo", agora)).toBe(false);
  });
});
