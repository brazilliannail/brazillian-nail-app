import {
  chaveConfere,
  emitirCodigo,
  getChaveMcp,
  lerClientId,
  origemPublica,
  respostaNaoConfigurado,
  urlRetornoRegistrada,
} from "@/lib/mcp-oauth";

export const dynamic = "force-dynamic";

type Pedido = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  nomeCliente: string;
};

function escapar(valor: string) {
  return valor.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function pagina(conteudo: string, status = 200) {
  const html = `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Conectar ao Brazillian Nail</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;background:#fdf6f8;color:#3b2a30;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:16px}
main{background:#fff;border-radius:16px;box-shadow:0 4px 24px rgba(0,0,0,.08);padding:28px;max-width:380px;width:100%}
h1{font-size:1.3rem;margin:0 0 12px}p{line-height:1.45;margin:0 0 12px}
label{display:block;font-weight:600;margin:16px 0 6px}input[type=password]{width:100%;box-sizing:border-box;font-size:1rem;padding:12px;border:1px solid #d9c3cb;border-radius:10px}
button{margin-top:16px;width:100%;font-size:1rem;padding:12px;border:0;border-radius:10px;background:#b5476b;color:#fff;font-weight:600;cursor:pointer}
.erro{background:#fde8ec;color:#9b1c3a;padding:10px 12px;border-radius:10px}.host{font-family:ui-monospace,monospace;font-size:.9rem}
</style></head><body><main>${conteudo}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https: http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
    },
  });
}

function paginaErro(mensagem: string) {
  return pagina(`<h1>Não foi possível conectar</h1><p class="erro">${escapar(mensagem)}</p><p>Volte ao Claude ou ao ChatGPT e tente adicionar o conector novamente.</p>`, 400);
}

function formulario(pedido: Pedido, erro?: string) {
  const host = new URL(pedido.redirectUri).host;
  const campos = { client_id: pedido.clientId, redirect_uri: pedido.redirectUri, code_challenge: pedido.codeChallenge, state: pedido.state };
  const ocultos = Object.entries(campos)
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${escapar(v)}">`)
    .join("");
  return pagina(
    `<h1>Conectar ao Brazillian Nail</h1>
<p><strong>${escapar(pedido.nomeCliente)}</strong> quer consultar a agenda, os atendimentos e o financeiro e lançar despesas no Brazillian Nail.</p>
<p>Depois de autorizar, você volta para <span class="host">${escapar(host)}</span>.</p>
${erro ? `<p class="erro">${escapar(erro)}</p>` : ""}
<form method="post">${ocultos}
<label for="chave">Chave de acesso do MCP</label>
<input id="chave" name="chave" type="password" autocomplete="current-password" required autofocus>
<button type="submit">Autorizar</button></form>`,
    erro ? 401 : 200,
  );
}

async function validarPedido(chave: string, origem: string, params: URLSearchParams | FormData): Promise<Pedido | string> {
  const get = (k: string) => {
    const v = params.get(k);
    return typeof v === "string" ? v : "";
  };
  const clientId = get("client_id");
  const redirectUri = get("redirect_uri");
  const codeChallenge = get("code_challenge");
  const cliente = clientId ? await lerClientId(chave, origem, clientId) : null;
  if (!cliente) return "Cliente não registrado. Remova o conector e adicione de novo.";
  if (!redirectUri || !urlRetornoRegistrada(redirectUri, cliente.redirectUris)) return "Endereço de retorno não reconhecido.";
  if (!/^[A-Za-z0-9\-_]{43}$/.test(codeChallenge)) return "Pedido sem PKCE (S256).";
  return { clientId, redirectUri, codeChallenge, state: get("state"), nomeCliente: cliente.nome };
}

export async function GET(request: Request) {
  const chave = getChaveMcp();
  if (!chave) return respostaNaoConfigurado();
  const params = new URL(request.url).searchParams;
  if (params.get("response_type") !== "code") return paginaErro("Tipo de resposta não suportado.");
  if (params.get("code_challenge_method") !== "S256") return paginaErro("O pedido precisa usar PKCE S256.");
  const pedido = await validarPedido(chave, origemPublica(request), params);
  return typeof pedido === "string" ? paginaErro(pedido) : formulario(pedido);
}

export async function POST(request: Request) {
  const chave = getChaveMcp();
  if (!chave) return respostaNaoConfigurado();
  const origem = origemPublica(request);
  const form = await request.formData();
  const pedido = await validarPedido(chave, origem, form);
  if (typeof pedido === "string") return paginaErro(pedido);

  const digitada = form.get("chave");
  if (typeof digitada !== "string" || !chaveConfere(digitada, chave)) {
    // Atraso fixo para desacelerar tentativas de adivinhar a chave.
    await new Promise((r) => setTimeout(r, 1500));
    return formulario(pedido, "Chave incorreta.");
  }

  const code = await emitirCodigo(chave, origem, pedido);
  const destino = new URL(pedido.redirectUri);
  destino.searchParams.set("code", code);
  if (pedido.state) destino.searchParams.set("state", pedido.state);
  destino.searchParams.set("iss", origem);
  return new Response(null, { status: 303, headers: { Location: destino.toString(), "Cache-Control": "no-store" } });
}
