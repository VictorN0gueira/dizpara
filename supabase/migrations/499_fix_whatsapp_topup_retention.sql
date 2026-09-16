-- Migration 499 — extra_whatsapp_campaigns_purchased (migration 486) nunca
-- foi adicionado à lista de retenção de 365 dias do cron
-- cleanup-org-activity-log (migration 343), que só conhecia os tipos de
-- evento que já existiam quando foi escrita. Consequência real: registro de
-- receita de top-up de WhatsApp está sendo apagado aos 60 dias, não 365.
-- O comentário original da 343 já previa esse risco: "Tipo novo que não for
-- adicionado aqui cai no padrão de 60 dias abaixo".
--
-- Isso NÃO recupera o que já foi apagado — o backfill de faturas
-- (Task 9/billing-backfill) cobre esse buraco, já que top-up é cobrança e
-- portanto tem fatura na Stripe independente do que sobrou em
-- org_activity_log.
DO $$
DECLARE
  v_jobid bigint;
BEGIN
  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'cleanup-org-activity-log';
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.unschedule(v_jobid);
  END IF;
END $$;

SELECT cron.schedule(
  'cleanup-org-activity-log',
  '0 3 * * *',
  $cron$
  DELETE FROM public.org_activity_log
  WHERE (
    (event_type IN (
      'plan_purchased', 'extra_leads_purchased', 'extra_ai_purchased',
      'extra_whatsapp_campaigns_purchased',
      'member_invited', 'member_removed', 'member_role_changed',
      'account_data_exported', 'terms_accepted', 'lgpd_rectification_requested',
      'subscription_cancel_requested', 'subscription_reactivated'
    ) AND created_at < NOW() - INTERVAL '365 days')
    OR
    (event_type NOT IN (
      'plan_purchased', 'extra_leads_purchased', 'extra_ai_purchased',
      'extra_whatsapp_campaigns_purchased',
      'member_invited', 'member_removed', 'member_role_changed',
      'account_data_exported', 'terms_accepted', 'lgpd_rectification_requested',
      'subscription_cancel_requested', 'subscription_reactivated'
    ) AND created_at < NOW() - INTERVAL '60 days')
  );
  $cron$
);
