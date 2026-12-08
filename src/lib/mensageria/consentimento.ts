import { prisma } from "@/lib/db";

/**
 * Consentimento para mensagens automáticas, por canal, no contato principal. `undefined` mantém o
 * valor atual. O descadastro (STOP/PARAR) não é desfeito aqui: só a própria cliente o desfaz,
 * respondendo START/VOLTAR.
 */
export async function registrarConsentimento(
  clienteId: string,
  canais: { whatsapp?: boolean; sms?: boolean },
  origem: string,
) {
  const contato = await prisma.contato.findFirst({ where: { clienteId, papel: "principal" }, select: { id: true } });
  if (!contato) throw new Error("Cliente sem contato principal: cadastre um telefone antes do consentimento.");
  if (canais.whatsapp === undefined && canais.sms === undefined) return null;
  return prisma.contato.update({
    where: { id: contato.id },
    data: {
      ...(canais.whatsapp !== undefined ? { consentimentoWhatsapp: canais.whatsapp } : {}),
      ...(canais.sms !== undefined ? { consentimentoSms: canais.sms } : {}),
      consentimentoRegistradoEm: new Date(),
      consentimentoOrigem: origem.slice(0, 200),
    },
    select: { consentimentoWhatsapp: true, consentimentoSms: true, descadastradoEm: true },
  });
}

/** Marca consentimento de WhatsApp em todos os contatos principais de clientes ativas que já
 * recebem lembretes manuais. Usado só por decisão explícita da usuária (tela Mensagens). */
export async function registrarConsentimentoWhatsappEmMassa(origem: string) {
  const r = await prisma.contato.updateMany({
    where: { papel: "principal", receberLembretes: true, consentimentoWhatsapp: false, descadastradoEm: null, cliente: { status: "ativa" } },
    data: { consentimentoWhatsapp: true, consentimentoRegistradoEm: new Date(), consentimentoOrigem: origem.slice(0, 200) },
  });
  return r.count;
}
