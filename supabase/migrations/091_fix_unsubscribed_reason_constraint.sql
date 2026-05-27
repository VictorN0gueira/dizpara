-- Migration 091: Expande o CHECK constraint de unsubscribed_reason
-- para incluir 'lgpd_erasure' (usado em 086_lgpd_lead_erasure.sql)
-- e 'opt_out_link' para clareza futura.
-- 'manual_unsubscribe' nunca foi válido — track function corrigida para usar 'opt_out'.

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_unsubscribed_reason_check;

ALTER TABLE public.leads
  ADD CONSTRAINT leads_unsubscribed_reason_check
    CHECK (unsubscribed_reason IN (
      'opt_out',       -- lead clicou em descadastro no e-mail (track function)
      'hard_bounce',   -- e-mail inválido/bloqueado (send-email auto-blacklist)
      'spam_report',   -- marcou como spam
      'manual',        -- operador removeu manualmente
      'lgpd_erasure'   -- apagamento de dados via solicitação LGPD (086_lgpd_lead_erasure)
    ));

COMMENT ON CONSTRAINT leads_unsubscribed_reason_check ON public.leads
  IS 'Valores válidos: opt_out, hard_bounce, spam_report, manual, lgpd_erasure';
