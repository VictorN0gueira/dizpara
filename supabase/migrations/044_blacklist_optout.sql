-- Sprint 4: Smart Blacklist + Opt-out LGPD
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS unsubscribed_email     BOOLEAN    NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS unsubscribed_whatsapp  BOOLEAN    NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS unsubscribed_at        TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS unsubscribed_reason    TEXT
    CHECK (unsubscribed_reason IN ('opt_out', 'hard_bounce', 'spam_report', 'manual'));

COMMENT ON COLUMN public.leads.unsubscribed_email    IS 'Lead solicitou remoção de lista de email (LGPD opt-out ou hard bounce)';
COMMENT ON COLUMN public.leads.unsubscribed_whatsapp IS 'Lead enviou mensagem de opt-out no WhatsApp';
COMMENT ON COLUMN public.leads.unsubscribed_reason   IS 'opt_out=pedido explícito, hard_bounce=email inexistente/bloqueado, spam_report=marcou como spam, manual=operador removeu';
