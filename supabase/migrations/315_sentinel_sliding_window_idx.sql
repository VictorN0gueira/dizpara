-- Fase 2.4 da auditoria completa (2026-07-28): suporte à nova sentinela em
-- janela deslizante (send-whatsapp/index.ts) — a query busca
-- WHERE campaign_id = ? AND recipient_type = 'lead' AND status IN (...)
-- ORDER BY sent_at DESC LIMIT 100. O índice existente mais próximo
-- (076_campaign_recipients_lead_idx.sql) é por lead_id, não campaign_id —
-- sem este índice, cada invocação de send-whatsapp faria um sort completo
-- de todos os recipients enviados da campanha pra pegar só os 100 mais
-- recentes, degradando em campanhas grandes.
CREATE INDEX IF NOT EXISTS campaign_recipients_sentinel_window_idx
  ON public.campaign_recipients(campaign_id, recipient_type, status, sent_at DESC);
