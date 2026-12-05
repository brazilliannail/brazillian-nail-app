import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { listarAniversariantes, nomeParaMensagem, prepararMensagemAniversario } from "@/lib/aniversarios-core";
import { prisma } from "@/lib/db";
import { smsHref, whatsappHref } from "@/lib/mensagens";
import { hojeNoSalao } from "@/lib/mcp-consultas";
import { dataLocal, escrita, executar, leitura } from "@/lib/mcp-util";
import { enviarLembreteManual } from "@/lib/mensageria/automacoes";
import { criarLogMensagem, descreverResultado, enviarParaContato } from "@/lib/mensageria/envio-core";
import { resumoMensagens } from "@/lib/mensageria/resumo";
import { somarDias } from "@/lib/mensageria/tempo";

/**
 * Ferramentas de mensagens do MCP: aniversariantes, links manuais do WhatsApp, envio de lembrete
 * e de mensagem personalizada, e resumo de quantidades e custos. Os envios passam pelo motor
 * único (envio-core), que respeita a chave geral, consentimento, limite mensal e não duplica.
 */

const envioConfirmado = z.literal(true).describe("true somente depois que a usuária confirmar o envio.");

async function contatoPrincipal(clienteId: string) {
  const cliente = await prisma.cliente.findUnique({
    where: { id: clienteId },
    select: { id: true, nome: true, nomePreferencia: true, contatos: { where: { papel: "principal" }, select: { id: true, telefone: true, idioma: true, canalPreferido: true } } },
  });
  if (!cliente) throw new Error("Cliente não encontrada. Use buscar_cliente para obter o id.");
  const contato = cliente.contatos[0];
  if (!contato) throw new Error("Cliente sem telefone cadastrado.");
  return { cliente, contato };
}

export function registrarFerramentasMensagens(server: McpServer) {
  server.registerTool(
    "listar_aniversariantes",
    {
      title: "Listar aniversariantes",
      description:
        "Lista as clientes que fazem aniversário numa data ou num período (ex.: 'quem faz aniversário amanhã?', 'nesta semana'). " +
        "Devolve id, nome completo, nome preferido, dia/mês, telefone, idioma e canal preferido. Nunca informa idade.",
      inputSchema: {
        data: dataLocal.optional().describe("Um dia (AAAA-MM-DD). Sem data nem período, usa hoje."),
        dataInicio: dataLocal.optional(),
        dataFim: dataLocal.optional(),
        incluirInativas: z.boolean().default(false),
      },
      annotations: leitura,
    },
    ({ data, dataInicio, dataFim, incluirInativas }) =>
      executar(async () => {
        const inicio = dataInicio ?? data ?? hojeNoSalao().data;
        const fim = dataFim ?? (dataInicio ? dataInicio : inicio);
        const lista = await listarAniversariantes(inicio, fim, incluirInativas);
        return {
          periodo: { inicio, fim },
          total: lista.length,
          aniversariantes: lista.map((a) => ({
            id: a.id,
            nome: a.nome,
            nomePreferencia: a.nomePreferencia,
            aniversario: `${String(a.dia).padStart(2, "0")}/${String(a.mes).padStart(2, "0")}`,
            data: a.data,
            telefone: a.telefone,
            idioma: a.idioma,
            canalPreferido: a.canalPreferido,
          })),
        };
      }),
  );

  server.registerTool(
    "preparar_mensagem_aniversario",
    {
      title: "Preparar mensagem de aniversário",
      description:
        "Monta a mensagem de aniversário no idioma da cliente e devolve o link do WhatsApp (wa.me) para a usuária enviar manualmente. " +
        "Não envia nada. Opcionalmente use um texto personalizado.",
      inputSchema: {
        clienteId: z.string().trim().min(1),
        mensagem: z.string().trim().max(1000).optional().describe("Texto personalizado; sem ele, usa o padrão."),
      },
      annotations: leitura,
    },
    ({ clienteId, mensagem }) => executar(() => prepararMensagemAniversario(clienteId, mensagem)),
  );

  server.registerTool(
    "preparar_link_whatsapp",
    {
      title: "Preparar link do WhatsApp",
      description:
        "Gera o link do WhatsApp (e do SMS) com uma mensagem pronta para a usuária enviar manualmente do próprio celular. " +
        "Não envia nada e não tem custo. Fica registrado no histórico como link manual.",
      inputSchema: {
        clienteId: z.string().trim().min(1),
        mensagem: z.string().trim().min(1).max(1000),
      },
      annotations: escrita,
    },
    ({ clienteId, mensagem }) =>
      executar(async () => {
        const { cliente, contato } = await contatoPrincipal(clienteId);
        const link = whatsappHref(contato.telefone, mensagem);
        if (!link) throw new Error("Telefone inválido para o WhatsApp.");
        await criarLogMensagem({
          clienteId: cliente.id,
          contatoId: contato.id,
          canal: "whatsapp",
          idioma: contato.idioma,
          textoPreparado: mensagem,
          statusMensagem: "preparada",
          tipo: "link_manual",
          direcao: "saida",
        });
        return {
          cliente: cliente.nome,
          telefone: contato.telefone,
          linkWhatsapp: link,
          linkSms: smsHref(contato.telefone, mensagem),
          aviso: "Envio manual: abra o link e toque em enviar.",
        };
      }),
  );

  server.registerTool(
    "enviar_lembrete",
    {
      title: "Enviar lembrete do agendamento",
      description:
        "Envia agora, pelo WhatsApp/SMS oficial, o lembrete de um agendamento (id de consultar_agenda_do_dia). " +
        "Confirme com a usuária antes. Não reenvia o mesmo lembrete no mesmo dia. " +
        "Se o envio automático estiver desligado ou não for permitido, devolve o link manual do WhatsApp.",
      inputSchema: { agendamentoId: z.string().trim().min(1), confirmacao: envioConfirmado },
      annotations: { ...escrita, openWorldHint: true },
    },
    ({ agendamentoId }) =>
      executar(async () => {
        const r = await enviarLembreteManual(agendamentoId);
        if (!r) throw new Error("Cliente sem contato principal ou inativa.");
        return { enviado: r.enviada, detalhes: descreverResultado(r), alertaLimite: r.alertaLimite, linkManual: r.enviada ? null : r.linkManual };
      }),
  );

  server.registerTool(
    "enviar_mensagem_personalizada",
    {
      title: "Enviar mensagem personalizada",
      description:
        "Envia um texto livre para a cliente pelo canal preferido. No WhatsApp, texto livre só é permitido até 24h depois da " +
        "última mensagem da cliente; fora disso, devolve o link manual. Confirme o texto com a usuária antes.",
      inputSchema: {
        clienteId: z.string().trim().min(1),
        mensagem: z.string().trim().min(1).max(1000),
        confirmacao: envioConfirmado,
      },
      annotations: { ...escrita, openWorldHint: true },
    },
    ({ clienteId, mensagem }) =>
      executar(async () => {
        const { contato } = await contatoPrincipal(clienteId);
        const hash = createHash("sha256").update(mensagem).digest("hex").slice(0, 16);
        const r = await enviarParaContato({
          tipo: "personalizada",
          automatico: false,
          contatoId: contato.id,
          chave: `personalizada:${contato.id}:${hojeNoSalao().data}:${hash}`,
          texto: mensagem,
          template: null,
        });
        return { enviado: r.enviada, detalhes: descreverResultado(r), alertaLimite: r.alertaLimite, linkManual: r.enviada ? null : r.linkManual };
      }),
  );

  server.registerTool(
    "resumo_mensagens",
    {
      title: "Resumo de mensagens e custos",
      description:
        "Quantas mensagens foram enviadas, entregues, lidas e falharam no mês, separado por WhatsApp e SMS, com custo estimado " +
        "e real (US$), limite mensal, percentual usado e quais automações estão ligadas.",
      inputSchema: { mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional().describe("AAAA-MM; padrão: mês atual.") },
      annotations: leitura,
    },
    ({ mes }) => executar(() => resumoMensagens(mes)),
  );

  server.registerTool(
    "aniversariantes_com_links",
    {
      title: "Aniversariantes com links prontos",
      description:
        "Para os próximos dias (padrão: hoje e amanhã), lista as aniversariantes já com a mensagem e o link do WhatsApp de cada uma, " +
        "para envio manual em sequência. Não envia nada.",
      inputSchema: { dias: z.number().int().min(1).max(31).default(2) },
      annotations: leitura,
    },
    ({ dias }) =>
      executar(async () => {
        const hoje = hojeNoSalao().data;
        const lista = await listarAniversariantes(hoje, somarDias(hoje, dias - 1));
        const itens = await Promise.all(lista.map((a) => prepararMensagemAniversario(a.id)));
        return {
          total: itens.length,
          itens: itens.map((i, n) => ({ ...i, data: lista[n].data, primeiroNome: nomeParaMensagem(lista[n].nome, lista[n].nomePreferencia) })),
          motivoManual: "A Meta não entrega mensagens de marketing (como aniversário) para números dos EUA; por isso o envio é manual.",
        };
      }),
  );
}
