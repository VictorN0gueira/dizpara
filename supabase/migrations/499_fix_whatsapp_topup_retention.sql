-- Migration 499 — extra_whatsapp_campaigns_purchased (migration 486) nunca
-- foi adicionado à lista de retenção de 365 dias do cron
-- cleanup-org-activity-log (migration 343), que só conhecia os tipos de
-- evento que já existiam quando foi escrita.
--
-- ACHADO REAL (verificação ao vivo antes de aplicar esta migration,
-- 2026-09-16): a consequência é bem pior do que "cai em 60 dias" — o job
-- 'cleanup-org-activity-log' que a 343 deveria ter criado NUNCA EXISTIU em
-- produção. A 343 usou `cron.unschedule('nome' text)` pra remover os 3 jobs
-- antigos antes de criar o novo — exatamente o bug já documentado no
-- CLAUDE.md deste projeto (esse overload filtra por username=current_user, e
-- os jobs foram criados com username diferente do que aplica a migration) —
-- então o unschedule das 3 chamadas foi um no-op silencioso, e os 3 jobs
-- antigos continuam rodando até hoje:
--   - dizpara-activity-log-cleanup: DELETE sem filtro de event_type,
--     created_at < 90 dias — apaga QUALQUER linha, inclusive as que
--     deveriam durar 365 dias.
--   - cleanup-activity-log-audit: 365 dias, só tipos financeiros/auditoria.
--   - cleanup-activity-log-operational: 60 dias, só tipos operacionais.
-- Como os 3 rodam toda noite (0 3 * * *) sem coordenação entre si, o job
-- sem filtro (90 dias) sempre apaga a linha antes do job de 365 dias ter
-- qualquer chance de preservá-la — ou seja, a retenção "de 365 dias" pra
-- eventos financeiros/auditoria nunca funcionou de verdade desde que esse
-- job sem filtro existe, não é um problema novo introduzido pelo top-up de
-- WhatsApp. Ver CLAUDE.md pra esse padrão (cron.unschedule(text) no-op)
-- ganhar mais uma instância confirmada.
--
-- Correção: usar cron.unschedule(jobid bigint) (não filtra por username,
-- já comprovado nas migrations 494/498) e mirar os 3 nomes REAIS que ainda
-- existem em produção, não o nome hipotético que a 343 assumia ter criado.
-- Idempotente: se 'cleanup-org-activity-log' já existir (reaplicação desta
-- migration), também é removido antes de recriar.
--
-- Isso NÃO recupera o que já foi apagado — o backfill de faturas
-- (Task 9/billing-backfill) cobre o buraco de receita de top-up de
-- WhatsApp especificamente, já que top-up é cobrança e portanto tem fatura
-- na Stripe independente do que sobrou em org_activity_log. Os demais tipos
-- financeiros/auditoria que também vinham sendo apagados aos 90 dias (não
-- só o top-up) não têm um backfill equivalente — perda aceita como já
-- ocorrida, esta migration só impede que continue daqui pra frente.
DO $$
DECLARE
  v_jobid bigint;
  v_jobname text;
BEGIN
  FOREACH v_jobname IN ARRAY ARRAY[
    'cleanup-org-activity-log',
    'dizpara-activity-log-cleanup',
    'cleanup-activity-log-audit',
    'cleanup-activity-log-operational'
  ]
  LOOP
    SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = v_jobname;
    IF v_jobid IS NOT NULL THEN
      PERFORM cron.unschedule(v_jobid);
    END IF;
  END LOOP;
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
