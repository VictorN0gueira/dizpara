-- ─────────────────────────────────────────────────────────────────────────────
-- 274: Corrige upsert quebrado em subscriptions por falta de UNIQUE(org_id)
--
-- Problema: stripe-webhook/index.ts (checkout.session.completed, modo assinatura)
-- e admin-actions/index.ts (grant_manual_trial) fazem
--   .upsert({...}, { onConflict: 'org_id' })
-- contra public.subscriptions, mas a tabela nunca teve uma constraint UNIQUE
-- em org_id sozinho (só stripe_customer_id e stripe_subscription_id são
-- únicos) — confirmado em produção que essa query falha com
-- "there is no unique or exclusion constraint matching the ON CONFLICT
-- specification". Isso significa que uma assinatura recorrente real nunca
-- foi gravada com sucesso via esse caminho (0 assinaturas reais na tabela
-- hoje, só sentinelas admin_grant_*/admin_trial_*).
--
-- Confirmado antes de aplicar: nenhuma org tem mais de 1 linha em
-- subscriptions hoje (SELECT org_id, count(*) ... HAVING count(*) > 1
-- retornou 0 linhas), então a constraint pode ser criada sem conflito.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.subscriptions
  ADD CONSTRAINT subscriptions_org_id_key UNIQUE (org_id);
