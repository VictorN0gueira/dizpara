-- Migration 238: Adicionar status 'pulado' em campaign_recipients
--
-- Contexto: quando um lead já foi contatado hoje via uma instância WhatsApp por
-- outra campanha (deduplicação cross-campanha), o sistema marcava o destinatário
-- como 'falhou' com error_kind='deduped_today'. Isso inflava o failed_count da
-- campanha e aparecia como falha na notificação de conclusão.
--
-- O status 'pulado' representa um skip intencional — o lead não recebeu a mensagem
-- desta campanha, mas não foi uma falha técnica. O trigger campaigns_update_counts
-- só conta 'falhou' em failed_count, então 'pulado' não aparece como falha.

ALTER TABLE public.campaign_recipients
  DROP CONSTRAINT IF EXISTS campaign_recipients_status_check;

ALTER TABLE public.campaign_recipients
  ADD CONSTRAINT campaign_recipients_status_check
  CHECK (status IN ('pendente', 'processando', 'enviado', 'falhou', 'pulado', 'abriu', 'clicou'));
