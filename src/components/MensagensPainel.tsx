"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { registrarConsentimentoEmMassaAction, salvarAutomacaoAction, salvarConfigMensageriaAction } from "@/lib/mensageria-actions";
import type { TipoAutomacao } from "@/lib/mensageria/automacoes";
import type { resumoMensagens } from "@/lib/mensageria/resumo";

export type DadosPainel = {
  resumo: Awaited<ReturnType<typeof resumoMensagens>>;
  config: { modo: "desligado" | "teste" | "producao"; limiteMensalUsd: number; alertaPercentual: number; numerosTeste: string[] };
  credenciais: Record<"apiKey" | "whatsapp" | "sms" | "webhook" | "cron" | "urlPublica", boolean>;
  automacoes: Array<{ tipo: TipoAutomacao; nome: string; ativo: boolean; textoPt: string; textoEn: string; template: string }>;
  aniversariantes: Array<{ id: string; nome: string; data: string; link: string | null }>;
  historico: Array<{ id: string; cliente: string; canal: string; direcao: string; tipo: string; status: string; texto: string; erro: string | null; custoUsd: number; quando: string }>;
  semConsentimento: number;
};

const NOME_MODO = { desligado: "Desligado (nada é enviado)", teste: "Teste (só números da lista)", producao: "Produção (clientes reais)" };
const card = "rounded-2xl border border-foreground/10 bg-background p-4 shadow-sm";
const botao = "rounded-lg bg-foreground px-3 py-2 text-sm font-medium text-background disabled:opacity-50";
const campo = "w-full rounded-lg border border-foreground/20 bg-background px-3 py-2 text-sm";

function usd(v: number) {
  return `US$ ${v.toFixed(v < 1 ? 4 : 2)}`;
}

function useAcao() {
  const router = useRouter();
  const [pendente, iniciar] = useTransition();
  const [mensagem, setMensagem] = useState<string | null>(null);
  const executar = (fn: () => Promise<unknown>, ok: string) =>
    iniciar(async () => {
      try {
        await fn();
        setMensagem(ok);
        router.refresh();
      } catch (e) {
        setMensagem(e instanceof Error ? e.message : "Erro ao salvar.");
      }
    });
  return { pendente, mensagem, executar };
}

function Configuracao({ dados }: { dados: DadosPainel }) {
  const [modo, setModo] = useState(dados.config.modo);
  const [limite, setLimite] = useState(String(dados.config.limiteMensalUsd));
  const [alerta, setAlerta] = useState(String(dados.config.alertaPercentual));
  const [numeros, setNumeros] = useState(dados.config.numerosTeste.join("\n"));
  const [confirmo, setConfirmo] = useState(false);
  const { pendente, mensagem, executar } = useAcao();
  return (
    <section className={card}>
      <h2 className="mb-3 font-semibold">Envio automático</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="text-sm">
          Modo
          <select className={campo} value={modo} onChange={(e) => setModo(e.target.value as typeof modo)}>
            {Object.entries(NOME_MODO).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          Limite mensal (US$)
          <input className={campo} type="number" min={0} step="0.5" value={limite} onChange={(e) => setLimite(e.target.value)} />
        </label>
        <label className="text-sm">
          Avisar ao chegar em (%)
          <input className={campo} type="number" min={1} max={100} value={alerta} onChange={(e) => setAlerta(e.target.value)} />
        </label>
      </div>
      <label className="mt-3 block text-sm">
        Números de teste (um por linha)
        <textarea className={campo} rows={2} value={numeros} onChange={(e) => setNumeros(e.target.value)} placeholder="+1 508 555 0100" />
      </label>
      {modo === "producao" && (
        <label className="mt-3 flex items-center gap-2 text-sm text-red-600">
          <input type="checkbox" checked={confirmo} onChange={(e) => setConfirmo(e.target.checked)} />
          Confirmo que as clientes com consentimento podem receber mensagens reais.
        </label>
      )}
      <div className="mt-3 flex items-center gap-3">
        <button
          className={botao}
          disabled={pendente}
          onClick={() =>
            executar(
              () =>
                salvarConfigMensageriaAction({
                  modo,
                  limiteMensalUsd: Number(limite),
                  alertaPercentual: Number(alerta),
                  numerosTeste: numeros.split(/\n|,/),
                  confirmoProducao: confirmo,
                }),
              "Configuração salva.",
            )
          }
        >
          Salvar
        </button>
        {mensagem && <span className="text-sm text-foreground/70">{mensagem}</span>}
      </div>
      <ul className="mt-4 grid gap-1 text-xs text-foreground/70 sm:grid-cols-3">
        {Object.entries({
          apiKey: "Chave da Telnyx",
          whatsapp: "Número do WhatsApp",
          sms: "Número de SMS",
          webhook: "Chave do webhook",
          cron: "Segredo do cron",
          urlPublica: "URL pública do app",
        }).map(([k, nome]) => (
          <li key={k}>
            {dados.credenciais[k as keyof DadosPainel["credenciais"]] ? "✅" : "⬜"} {nome}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Automacao({ a }: { a: DadosPainel["automacoes"][number] }) {
  const [ativo, setAtivo] = useState(a.ativo);
  const [pt, setPt] = useState(a.textoPt);
  const [en, setEn] = useState(a.textoEn);
  const { pendente, mensagem, executar } = useAcao();
  return (
    <div className="border-t border-foreground/10 py-3 first:border-t-0">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="font-medium">{a.nome}</p>
          <p className="text-xs text-foreground/60">Template do WhatsApp: {a.template}</p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={ativo} onChange={(e) => setAtivo(e.target.checked)} /> Ligada
        </label>
      </div>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <textarea className={campo} rows={3} value={pt} onChange={(e) => setPt(e.target.value)} aria-label="Texto em português" />
        <textarea className={campo} rows={3} value={en} onChange={(e) => setEn(e.target.value)} aria-label="Texto em inglês" />
      </div>
      <div className="mt-2 flex items-center gap-3">
        <button className={botao} disabled={pendente} onClick={() => executar(() => salvarAutomacaoAction(a.tipo, { ativo, textoPt: pt, textoEn: en }), "Salvo.")}>
          Salvar
        </button>
        {mensagem && <span className="text-sm text-foreground/70">{mensagem}</span>}
      </div>
    </div>
  );
}

function Consentimento({ total }: { total: number }) {
  const [texto, setTexto] = useState("");
  const { pendente, mensagem, executar } = useAcao();
  if (total === 0) return null;
  return (
    <section className={card}>
      <h2 className="mb-1 font-semibold">Consentimento</h2>
      <p className="text-sm text-foreground/70">
        {total} cliente(s) ativa(s) recebem lembretes, mas ainda não têm consentimento registrado para o WhatsApp automático.
        Só registre se elas autorizaram receber mensagens do salão. Para registrar todas, digite CONFIRMO.
      </p>
      <div className="mt-2 flex gap-2">
        <input className={campo} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="CONFIRMO" />
        <button className={botao} disabled={pendente} onClick={() => executar(() => registrarConsentimentoEmMassaAction(texto), "Consentimento registrado.")}>
          Registrar
        </button>
      </div>
      {mensagem && <p className="mt-2 text-sm text-foreground/70">{mensagem}</p>}
    </section>
  );
}

export function MensagensPainel({ dados }: { dados: DadosPainel }) {
  const r = dados.resumo;
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold">Mensagens</h1>
        <p className="text-sm text-foreground/60">WhatsApp e SMS automáticos, custos do mês ({r.mes}) e aniversariantes.</p>
      </div>
      {r.alerta && (
        <div className="rounded-xl border border-amber-400 bg-amber-50 p-3 text-sm text-amber-900">
          {r.limiteAtingido
            ? "Limite mensal atingido: os envios pagos estão suspensos até o próximo mês ou até aumentar o limite."
            : `Atenção: ${r.percentualDoLimite}% do limite mensal já foi usado.`}
        </div>
      )}
      <section className={`${card} grid gap-3 sm:grid-cols-4`}>
        <div><p className="text-xs text-foreground/60">WhatsApp enviadas</p><p className="text-xl font-semibold">{r.whatsapp.enviadas}</p><p className="text-xs">{r.whatsapp.entregues} entregues · {r.whatsapp.falhas} falhas</p></div>
        <div><p className="text-xs text-foreground/60">SMS enviados</p><p className="text-xl font-semibold">{r.sms.enviadas}</p><p className="text-xs">{r.sms.entregues} entregues · {r.sms.falhas} falhas</p></div>
        <div><p className="text-xs text-foreground/60">Custo do mês</p><p className="text-xl font-semibold">{usd(r.totalUsd)}</p><p className="text-xs">WhatsApp {usd(r.whatsapp.custoEstimadoUsd)} · SMS {usd(r.sms.custoEstimadoUsd)} (estimado)</p></div>
        <div><p className="text-xs text-foreground/60">Limite</p><p className="text-xl font-semibold">{usd(r.limiteMensalUsd)}</p><p className="text-xs">{r.percentualDoLimite}% usado</p></div>
      </section>
      <Configuracao dados={dados} />
      <Consentimento total={dados.semConsentimento} />
      <section className={card}>
        <h2 className="mb-1 font-semibold">Automações</h2>
        <p className="mb-2 text-xs text-foreground/60">
          Variáveis: {"{nome} {data} {horario} {servico} {endereco}"}. O texto vale para o SMS; no WhatsApp a Meta exige o template
          aprovado com o mesmo conteúdo (ao mudar o texto, o template precisa ser reenviado para aprovação).
        </p>
        {dados.automacoes.map((a) => (
          <Automacao key={a.tipo} a={a} />
        ))}
      </section>
      <section className={card}>
        <h2 className="mb-2 font-semibold">Aniversariantes dos próximos 7 dias</h2>
        {dados.aniversariantes.length === 0 ? (
          <p className="text-sm text-foreground/60">Nenhuma aniversariante.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {dados.aniversariantes.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-2">
                <span>{a.data.slice(8, 10)}/{a.data.slice(5, 7)} · {a.nome}</span>
                {a.link ? (
                  <a className="text-green-700 underline" href={a.link} target="_blank" rel="noreferrer">Enviar parabéns no WhatsApp</a>
                ) : (
                  <span className="text-foreground/50">sem telefone</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className={card}>
        <h2 className="mb-2 font-semibold">Histórico recente</h2>
        {dados.historico.length === 0 ? (
          <p className="text-sm text-foreground/60">Nenhuma mensagem ainda.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {dados.historico.map((h) => (
              <li key={h.id} className="border-t border-foreground/10 pt-2 first:border-t-0 first:pt-0">
                <p>
                  <span className="font-medium">{h.cliente}</span> · {h.direcao === "entrada" ? "recebida" : h.tipo} · {h.canal} · {h.status}
                  {h.custoUsd > 0 && ` · ${usd(h.custoUsd)}`} · {new Date(h.quando).toLocaleString("pt-BR", { timeZone: "America/New_York" })}
                </p>
                <p className="line-clamp-2 text-foreground/60">{h.texto}</p>
                {h.erro && <p className="text-xs text-red-600">{h.erro}</p>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
