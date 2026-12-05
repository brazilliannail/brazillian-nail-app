import { prisma } from "@/lib/db";
import { MICRO_POR_CENTAVO, microParaDolar } from "@/lib/mensageria/custos";
import { configMensageria } from "@/lib/mensageria/envio-core";
import { intervaloDoMes, mesNoSalao } from "@/lib/mensageria/tempo";
import { NOMES_AUTOMACAO, type TipoAutomacao } from "@/lib/mensageria/automacoes";

const CONTAM = new Set(["enviando", "enviada", "entregue", "lida"]);

/** Quantas mensagens e quanto custaram no mês (fuso do salão), por canal, com o limite. */
export async function resumoMensagens(mes = mesNoSalao()) {
  const { inicio, fim } = intervaloDoMes(mes);
  const linhas = await prisma.mensagemLog.findMany({
    where: { preparadoEm: { gte: inicio, lt: fim } },
    select: { canal: true, direcao: true, provedor: true, statusMensagem: true, custoEstimadoMicro: true, custoRealMicro: true },
  });
  const canal = (nome: string) => {
    const automaticas = linhas.filter((l) => l.canal === nome && l.direcao === "saida" && l.provedor);
    const pagas = automaticas.filter((l) => CONTAM.has(l.statusMensagem));
    const estimado = pagas.reduce((s, l) => s + l.custoEstimadoMicro, 0);
    const comReal = pagas.filter((l) => l.custoRealMicro !== null);
    return {
      enviadas: pagas.length,
      entregues: automaticas.filter((l) => l.statusMensagem === "entregue" || l.statusMensagem === "lida").length,
      lidas: automaticas.filter((l) => l.statusMensagem === "lida").length,
      falhas: automaticas.filter((l) => l.statusMensagem === "falhou").length,
      recebidas: linhas.filter((l) => l.canal === nome && l.direcao === "entrada").length,
      linksManuais: linhas.filter((l) => l.canal === nome && l.direcao === "saida" && !l.provedor).length,
      custoEstimadoUsd: microParaDolar(estimado),
      custoRealUsd: comReal.length ? microParaDolar(comReal.reduce((s, l) => s + (l.custoRealMicro ?? 0), 0)) : null,
      gastoMicro: pagas.reduce((s, l) => s + (l.custoRealMicro ?? l.custoEstimadoMicro), 0),
    };
  };
  const whatsapp = canal("whatsapp");
  const sms = canal("sms");
  const config = await configMensageria();
  const automacoes = await prisma.automacaoMensagem.findMany({ select: { tipo: true, ativo: true }, orderBy: { tipo: "asc" } });
  const gasto = whatsapp.gastoMicro + sms.gastoMicro;
  const limiteMicro = config.limiteMensalCentavos * MICRO_POR_CENTAVO;
  const percentual = limiteMicro > 0 ? Math.round((gasto / limiteMicro) * 100) : 0;
  const semMicro = (c: typeof whatsapp) => {
    const resto: Partial<typeof whatsapp> = { ...c };
    delete resto.gastoMicro;
    return resto as Omit<typeof whatsapp, "gastoMicro">;
  };
  return {
    mes,
    modo: config.modo,
    whatsapp: semMicro(whatsapp),
    sms: semMicro(sms),
    totalUsd: microParaDolar(gasto),
    limiteMensalUsd: config.limiteMensalCentavos / 100,
    percentualDoLimite: percentual,
    alerta: percentual >= config.alertaPercentual,
    limiteAtingido: gasto >= limiteMicro,
    automacoes: automacoes.map((a) => ({ tipo: a.tipo, nome: NOMES_AUTOMACAO[a.tipo as TipoAutomacao] ?? a.tipo, ativa: a.ativo })),
  };
}
