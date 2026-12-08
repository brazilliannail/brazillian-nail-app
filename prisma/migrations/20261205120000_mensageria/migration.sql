-- Mensageria automática (WhatsApp/SMS via Telnyx), lembretes automáticos e controle de custos.
--
-- Aditiva: só acrescenta colunas (com padrão) e uma tabela nova. Nenhuma linha existente é
-- apagada; o histórico em mensagens_log continua válido (as colunas novas recebem o padrão
-- "manual"/"saida"). Tudo nasce DESLIGADO: configuracoes.mensageria_modo = 'desligado' e todas
-- as automações com ativo = false — nada é enviado até a usuária ligar explicitamente.

-- Histórico de mensagens: provedor, ids externos, entrega, custo e chave contra duplicidade.
ALTER TABLE "mensagens_log" ADD COLUMN "tipo" TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE "mensagens_log" ADD COLUMN "direcao" TEXT NOT NULL DEFAULT 'saida';
ALTER TABLE "mensagens_log" ADD COLUMN "provedor" TEXT;
ALTER TABLE "mensagens_log" ADD COLUMN "agendamento_id" TEXT;
ALTER TABLE "mensagens_log" ADD COLUMN "id_externo" TEXT;
ALTER TABLE "mensagens_log" ADD COLUMN "chave_envio" TEXT;
ALTER TABLE "mensagens_log" ADD COLUMN "erro" TEXT;
ALTER TABLE "mensagens_log" ADD COLUMN "segmentos" INTEGER;
ALTER TABLE "mensagens_log" ADD COLUMN "custo_estimado_micro" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "mensagens_log" ADD COLUMN "custo_real_micro" INTEGER;
ALTER TABLE "mensagens_log" ADD COLUMN "enviado_em" TIMESTAMP(3);
ALTER TABLE "mensagens_log" ADD COLUMN "entregue_em" TIMESTAMP(3);
ALTER TABLE "mensagens_log" ADD COLUMN "lido_em" TIMESTAMP(3);
ALTER TABLE "mensagens_log" ADD COLUMN "atualizado_em" TIMESTAMP(3);

CREATE UNIQUE INDEX "mensagens_log_id_externo_key" ON "mensagens_log"("id_externo");
CREATE UNIQUE INDEX "mensagens_log_chave_envio_key" ON "mensagens_log"("chave_envio");
CREATE INDEX "mensagens_log_agendamento_id_idx" ON "mensagens_log"("agendamento_id");
CREATE INDEX "mensagens_log_contato_id_idx" ON "mensagens_log"("contato_id");

ALTER TABLE "mensagens_log" ADD CONSTRAINT "mensagens_log_agendamento_id_fkey"
  FOREIGN KEY ("agendamento_id") REFERENCES "agendamentos"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Consentimento por canal e descadastro (STOP/PARAR). Padrão: sem consentimento.
ALTER TABLE "contatos" ADD COLUMN "consentimento_whatsapp" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "contatos" ADD COLUMN "consentimento_sms" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "contatos" ADD COLUMN "consentimento_registrado_em" TIMESTAMP(3);
ALTER TABLE "contatos" ADD COLUMN "consentimento_origem" TEXT;
ALTER TABLE "contatos" ADD COLUMN "descadastrado_em" TIMESTAMP(3);

-- Chave geral, limite mensal (centavos de US$) e números liberados no modo de teste.
ALTER TABLE "configuracoes" ADD COLUMN "mensageria_modo" TEXT NOT NULL DEFAULT 'desligado';
ALTER TABLE "configuracoes" ADD COLUMN "mensageria_limite_mensal_centavos" INTEGER NOT NULL DEFAULT 1000;
ALTER TABLE "configuracoes" ADD COLUMN "mensageria_alerta_percentual" INTEGER NOT NULL DEFAULT 80;
ALTER TABLE "configuracoes" ADD COLUMN "mensageria_numeros_teste" TEXT NOT NULL DEFAULT '[]';

-- Automações: uma linha por tipo, todas desligadas.
CREATE TABLE "automacoes_mensagem" (
    "tipo" TEXT NOT NULL,
    "ativo" BOOLEAN NOT NULL DEFAULT false,
    "texto_pt" TEXT NOT NULL,
    "texto_en" TEXT NOT NULL,
    "template_whatsapp" TEXT NOT NULL,
    "atualizado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "automacoes_mensagem_pkey" PRIMARY KEY ("tipo")
);

INSERT INTO "automacoes_mensagem" ("tipo", "ativo", "texto_pt", "texto_en", "template_whatsapp") VALUES
('confirmacao_agendamento', false,
 'Olá {nome}! Seu horário no Brazillian Nail foi agendado para {data} às {horario} ({servico}). Endereço: {endereco}.',
 'Hi {nome}! Your Brazillian Nail appointment is booked for {data} at {horario} ({servico}). Address: {endereco}.',
 'bn_confirmacao_agendamento'),
('lembrete_dia_anterior', false,
 'Olá {nome}! Lembrete do seu horário amanhã, {data}, às {horario} ({servico}) no Brazillian Nail. Responda 1 para confirmar ou 2 para cancelar.',
 'Hi {nome}! Reminder of your Brazillian Nail appointment tomorrow, {data}, at {horario} ({servico}). Reply 1 to confirm or 2 to cancel.',
 'bn_lembrete_dia_anterior'),
('aviso_cancelamento', false,
 'Olá {nome}, seu horário de {data} às {horario} no Brazillian Nail foi cancelado. Para remarcar, é só responder esta mensagem.',
 'Hi {nome}, your Brazillian Nail appointment on {data} at {horario} was cancelled. Reply to this message to reschedule.',
 'bn_aviso_cancelamento'),
('aviso_remarcacao', false,
 'Olá {nome}! Seu horário no Brazillian Nail foi remarcado para {data} às {horario} ({servico}).',
 'Hi {nome}! Your Brazillian Nail appointment was moved to {data} at {horario} ({servico}).',
 'bn_aviso_remarcacao');

-- Novos estados do histórico (os antigos continuam válidos) e domínios das colunas novas.
ALTER TABLE "mensagens_log" DROP CONSTRAINT "mensagens_log_status_check";
ALTER TABLE "mensagens_log" ADD CONSTRAINT "mensagens_log_status_check"
  CHECK ("status_mensagem" IN ('preparada', 'enviada', 'cancelada', 'enviando', 'entregue', 'lida', 'falhou', 'recebida'));
ALTER TABLE "mensagens_log" ADD CONSTRAINT "mensagens_log_direcao_check" CHECK ("direcao" IN ('saida', 'entrada'));
ALTER TABLE "mensagens_log" ADD CONSTRAINT "mensagens_log_custos_check"
  CHECK ("custo_estimado_micro" >= 0 AND ("custo_real_micro" IS NULL OR "custo_real_micro" >= 0));
ALTER TABLE "configuracoes" ADD CONSTRAINT "configuracoes_mensageria_modo_check"
  CHECK ("mensageria_modo" IN ('desligado', 'teste', 'producao'));
ALTER TABLE "configuracoes" ADD CONSTRAINT "configuracoes_mensageria_limite_check"
  CHECK ("mensageria_limite_mensal_centavos" >= 0 AND "mensageria_alerta_percentual" BETWEEN 1 AND 100);
