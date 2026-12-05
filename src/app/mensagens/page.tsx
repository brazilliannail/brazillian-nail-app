import { requireRosangela } from "@/lib/auth/authorization";
import { prisma } from "@/lib/db";
import { listarAniversariantes, prepararMensagemAniversario } from "@/lib/aniversarios-core";
import { hojeNoSalao } from "@/lib/mcp-consultas";
import { NOMES_AUTOMACAO, TIPOS_AUTOMACAO, type TipoAutomacao } from "@/lib/mensageria/automacoes";
import { configMensageria } from "@/lib/mensageria/envio-core";
import { resumoMensagens } from "@/lib/mensageria/resumo";
import { somarDias } from "@/lib/mensageria/tempo";
import { MensagensPainel, type DadosPainel } from "@/components/MensagensPainel";

export const dynamic = "force-dynamic";

export default async function MensagensPage() {
  await requireRosangela();
  const hoje = hojeNoSalao().data;
  const [resumo, config, automacoes, aniversariantes, historico, semConsentimento] = await Promise.all([
    resumoMensagens(),
    configMensageria(),
    prisma.automacaoMensagem.findMany(),
    listarAniversariantes(hoje, somarDias(hoje, 6)),
    prisma.mensagemLog.findMany({
      orderBy: { preparadoEm: "desc" },
      take: 30,
      select: {
        id: true, canal: true, direcao: true, tipo: true, statusMensagem: true, textoPreparado: true, erro: true,
        custoEstimadoMicro: true, custoRealMicro: true, preparadoEm: true, cliente: { select: { nome: true } },
      },
    }),
    prisma.contato.count({ where: { papel: "principal", receberLembretes: true, consentimentoWhatsapp: false, descadastradoEm: null, cliente: { status: "ativa" } } }),
  ]);
  const links = await Promise.all(aniversariantes.map((a) => prepararMensagemAniversario(a.id)));

  const dados: DadosPainel = {
    resumo,
    config: {
      modo: config.modo,
      limiteMensalUsd: config.limiteMensalCentavos / 100,
      alertaPercentual: config.alertaPercentual,
      numerosTeste: config.numerosTeste,
    },
    credenciais: {
      apiKey: Boolean(process.env.TELNYX_API_KEY),
      whatsapp: Boolean(process.env.TELNYX_WHATSAPP_NUMERO),
      sms: Boolean(process.env.TELNYX_SMS_NUMERO),
      webhook: Boolean(process.env.TELNYX_PUBLIC_KEY),
      cron: Boolean(process.env.CRON_SECRET),
      urlPublica: Boolean(process.env.APP_URL_PUBLICA),
    },
    automacoes: TIPOS_AUTOMACAO.map((tipo: TipoAutomacao) => {
      const a = automacoes.find((x) => x.tipo === tipo);
      return { tipo, nome: NOMES_AUTOMACAO[tipo], ativo: a?.ativo ?? false, textoPt: a?.textoPt ?? "", textoEn: a?.textoEn ?? "", template: a?.templateWhatsapp ?? "" };
    }),
    aniversariantes: aniversariantes.map((a, i) => ({ id: a.id, nome: a.nome, data: a.data, link: links[i].linkWhatsapp })),
    historico: historico.map((h) => ({
      id: h.id,
      cliente: h.cliente.nome,
      canal: h.canal,
      direcao: h.direcao,
      tipo: h.tipo,
      status: h.statusMensagem,
      texto: h.textoPreparado,
      erro: h.erro,
      custoUsd: (h.custoRealMicro ?? h.custoEstimadoMicro) / 1_000_000,
      quando: h.preparadoEm.toISOString(),
    })),
    semConsentimento,
  };
  return <MensagensPainel dados={dados} />;
}
