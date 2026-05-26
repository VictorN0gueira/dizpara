-- Índice para a checagem de campanha marketing no whatsapp-webhook.
-- A query busca: WHERE lead_id = ? AND status IN (...) ORDER BY sent_at DESC LIMIT 1
-- Sem este índice, o PostgreSQL faz full scan em campaign_recipients para cada mensagem
-- inbound recebida, degradando em orgs com grande volume de disparos.
CREATE INDEX IF NOT EXISTS campaign_recipients_lead_status_sent_idx
  ON public.campaign_recipients(lead_id, status, sent_at DESC);
