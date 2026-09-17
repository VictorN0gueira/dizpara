-- Migration 502 — schema de apoio pra "transferir membro entre orgs":
-- (1) campaign_schedules.disabled_reason ganha um valor novo pra identificar
-- campanhas pausadas por transferência de membro (a campanha resolve sua
-- audiência a partir de lead_favorites do usuário em favorites_user_id --
-- se ele for movido de org, a campanha precisa parar sem apagar nada, pra
-- alguém da org antiga perceber e reconfigurar); (2) os 2 event_type novos
-- de org_activity_log (member_transferred_out/in) entram na retenção de
-- 365 dias, junto dos outros eventos de gestão de equipe -- sem isso, cairiam
-- no padrão de 60 dias por esquecimento, exatamente o incidente já
-- documentado no CLAUDE.md (migration 499, job de cron que nunca foi
-- consolidado de verdade).

-- Antes de aplicar de verdade (Tarefa 6), confirme o nome real com:
-- SELECT conname FROM pg_constraint WHERE conrelid = 'campaign_schedules'::regclass
--   AND contype = 'c' AND conname LIKE '%disabled_reason%';

-- ─── 1. CHECK de campaign_schedules.disabled_reason ────────────────────────
-- Constraint é anônima -- nome gerado pelo Postgres. Cola a lista INTEIRA de
-- valores já existentes (nunca reescrever um CHECK/CASE grande sem colar o
-- conteúdo anterior por completo -- lição do plan_resource_limit(),
-- CLAUDE.md) + o valor novo 'member_transferred'.
ALTER TABLE public.campaign_schedules
  DROP CONSTRAINT IF EXISTS campaign_schedules_disabled_reason_check;

ALTER TABLE public.campaign_schedules
  ADD CONSTRAINT campaign_schedules_disabled_reason_check
  CHECK (disabled_reason IS NULL OR disabled_reason IN (
    'user', 'max_occurrences', 'ends_at', 'consecutive_failures',
    'consecutive_skips', 'plan_downgrade', 'member_transferred'
  ));

-- ─── 2. Retenção de org_activity_log (mesmo padrão da migration 499) ───────
-- cron.unschedule('nome' text) é no-op silencioso neste projeto (filtra por
-- username, migrations rodam como role diferente de quem criou o job) --
-- sempre buscar jobid pelo nome primeiro e usar cron.unschedule(jobid bigint).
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
      'member_transferred_out', 'member_transferred_in',
      'account_data_exported', 'terms_accepted', 'lgpd_rectification_requested',
      'subscription_cancel_requested', 'subscription_reactivated'
    ) AND created_at < NOW() - INTERVAL '365 days')
    OR
    (event_type NOT IN (
      'plan_purchased', 'extra_leads_purchased', 'extra_ai_purchased',
      'extra_whatsapp_campaigns_purchased',
      'member_invited', 'member_removed', 'member_role_changed',
      'member_transferred_out', 'member_transferred_in',
      'account_data_exported', 'terms_accepted', 'lgpd_rectification_requested',
      'subscription_cancel_requested', 'subscription_reactivated'
    ) AND created_at < NOW() - INTERVAL '60 days')
  );
  $cron$
);
