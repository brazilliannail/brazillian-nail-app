/**
 * Provedores de envio. Em testes (NODE_ENV=test) SEMPRE se usa o provedor em memória, que nunca
 * acessa a rede. Em produção, a Telnyx só é usada quando as credenciais existem nas variáveis de
 * ambiente; sem elas, nenhum envio sai (o motor responde "provedor não configurado").
 *
 * Variáveis (Vercel → Settings → Environment Variables), todas opcionais até a ativação:
 * - TELNYX_API_KEY: chave da API (Bearer).
 * - TELNYX_WHATSAPP_NUMERO: número do WhatsApp em +E.164 (ex.: +15088157717), após a coexistência.
 * - TELNYX_SMS_NUMERO: número de SMS em +E.164 (pode ser o mesmo), após o registro 10DLC.
 * - TELNYX_MESSAGING_PROFILE_ID: perfil de mensagens (opcional para WhatsApp com número SMS).
 * - TELNYX_PUBLIC_KEY: chave pública (base64) para validar os webhooks.
 */

export type TemplateWhatsapp = {
  nome: string;
  idioma: "pt_BR" | "en_US";
  parametros: string[];
};

export type ResultadoProvedor = { idExterno: string };

export interface ProvedorMensagens {
  readonly nome: string;
  whatsappDisponivel(): boolean;
  smsDisponivel(): boolean;
  enviarWhatsappTemplate(para: string, template: TemplateWhatsapp, chave: string): Promise<ResultadoProvedor>;
  enviarWhatsappTexto(para: string, texto: string, chave: string): Promise<ResultadoProvedor>;
  enviarSms(para: string, texto: string, chave: string): Promise<ResultadoProvedor>;
}

/* ------------------------------ memória (testes) ------------------------------ */

export type EnvioRegistrado = {
  canal: "whatsapp" | "sms";
  para: string;
  chave: string;
  template?: TemplateWhatsapp;
  texto?: string;
  idExterno: string;
};

class ProvedorMemoria implements ProvedorMensagens {
  readonly nome = "memoria";
  enviados: EnvioRegistrado[] = [];
  falharProximo: string | null = null;
  private contador = 0;

  whatsappDisponivel() {
    return true;
  }
  smsDisponivel() {
    return true;
  }
  private registrar(envio: Omit<EnvioRegistrado, "idExterno">) {
    if (this.falharProximo) {
      const msg = this.falharProximo;
      this.falharProximo = null;
      throw new Error(msg);
    }
    this.contador += 1;
    const idExterno = `mem-${this.contador}-${Date.now()}`;
    this.enviados.push({ ...envio, idExterno });
    return { idExterno };
  }
  async enviarWhatsappTemplate(para: string, template: TemplateWhatsapp, chave: string) {
    return this.registrar({ canal: "whatsapp", para, chave, template });
  }
  async enviarWhatsappTexto(para: string, texto: string, chave: string) {
    return this.registrar({ canal: "whatsapp", para, chave, texto });
  }
  async enviarSms(para: string, texto: string, chave: string) {
    return this.registrar({ canal: "sms", para, chave, texto });
  }
  limpar() {
    this.enviados = [];
    this.falharProximo = null;
  }
}

const memoriaGlobal = globalThis as unknown as { brazillianNailProvedorMemoria?: ProvedorMemoria };
export function provedorMemoria() {
  memoriaGlobal.brazillianNailProvedorMemoria ??= new ProvedorMemoria();
  return memoriaGlobal.brazillianNailProvedorMemoria;
}

/* ----------------------------------- Telnyx ----------------------------------- */

const TELNYX_API = "https://api.telnyx.com/v2";
const TIMEOUT_MS = 10_000;

function chaveIdempotencia(chave: string) {
  return chave.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 255);
}

class ProvedorTelnyx implements ProvedorMensagens {
  readonly nome = "telnyx";
  constructor(
    private apiKey: string,
    private numeroWhatsapp: string | undefined,
    private numeroSms: string | undefined,
    private perfilMensagens: string | undefined,
    private webhookUrl: string | undefined,
  ) {}

  whatsappDisponivel() {
    return Boolean(this.numeroWhatsapp);
  }
  smsDisponivel() {
    return Boolean(this.numeroSms);
  }

  private async post(caminho: string, corpo: object, chave: string): Promise<ResultadoProvedor> {
    const resposta = await fetch(`${TELNYX_API}${caminho}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": chaveIdempotencia(chave),
      },
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = (await resposta.json().catch(() => null)) as { data?: { id?: string }; errors?: Array<{ title?: string; detail?: string; code?: string }> } | null;
    if (!resposta.ok || !json?.data?.id) {
      const e = json?.errors?.[0];
      throw new Error(`Telnyx ${resposta.status}: ${e?.detail ?? e?.title ?? "erro desconhecido"}${e?.code ? ` (${e.code})` : ""}`);
    }
    return { idExterno: json.data.id };
  }

  private extras() {
    return {
      ...(this.perfilMensagens ? { messaging_profile_id: this.perfilMensagens } : {}),
      ...(this.webhookUrl ? { webhook_url: this.webhookUrl } : {}),
    };
  }

  async enviarWhatsappTemplate(para: string, template: TemplateWhatsapp, chave: string) {
    if (!this.numeroWhatsapp) throw new Error("Número de WhatsApp da Telnyx não configurado.");
    return this.post(
      "/messages/whatsapp",
      {
        from: this.numeroWhatsapp,
        to: para,
        type: "WHATSAPP",
        ...this.extras(),
        whatsapp_message: {
          type: "template",
          template: {
            name: template.nome,
            language: { code: template.idioma, policy: "deterministic" },
            components: [{ type: "body", parameters: template.parametros.map((text) => ({ type: "text", text })) }],
          },
        },
      },
      chave,
    );
  }

  async enviarWhatsappTexto(para: string, texto: string, chave: string) {
    if (!this.numeroWhatsapp) throw new Error("Número de WhatsApp da Telnyx não configurado.");
    return this.post(
      "/messages/whatsapp",
      { from: this.numeroWhatsapp, to: para, type: "WHATSAPP", ...this.extras(), whatsapp_message: { type: "text", text: { body: texto, preview_url: false } } },
      chave,
    );
  }

  async enviarSms(para: string, texto: string, chave: string) {
    if (!this.numeroSms) throw new Error("Número de SMS da Telnyx não configurado.");
    return this.post("/messages", { from: this.numeroSms, to: para, text: texto, ...this.extras() }, chave);
  }
}

/** Provedor ativo, ou null quando não há credenciais (nada é enviado). */
export function obterProvedor(): ProvedorMensagens | null {
  if (process.env.NODE_ENV === "test" || process.env.VITEST) return provedorMemoria();
  const apiKey = process.env.TELNYX_API_KEY;
  if (!apiKey) return null;
  const base = process.env.APP_URL_PUBLICA?.replace(/\/$/, "");
  return new ProvedorTelnyx(
    apiKey,
    process.env.TELNYX_WHATSAPP_NUMERO || undefined,
    process.env.TELNYX_SMS_NUMERO || undefined,
    process.env.TELNYX_MESSAGING_PROFILE_ID || undefined,
    base ? `${base}/api/mensagens/webhook` : undefined,
  );
}

/** Telefone armazenado (qualquer formatação) → +E.164. Números de 10 dígitos são dos EUA. */
export function paraE164(telefone: string): string | null {
  const digitos = telefone.replace(/\D/g, "");
  if (digitos.length === 10) return `+1${digitos}`;
  if (digitos.length === 11 && digitos.startsWith("1")) return `+${digitos}`;
  if (digitos.length >= 11 && digitos.length <= 15) return `+${digitos}`;
  return null;
}
