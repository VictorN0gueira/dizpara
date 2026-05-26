-- Migration 070: Garante que ai_qualify_lead está habilitado para Pro/Business
--
-- Problema: migration 066 desabilitou triggers ai_qualify_lead para orgs 'inicial'.
-- Se a org depois foi upgradeada para Pro/Business via painel admin (update direto
-- em organizations.plan sem passar pelo trigger Stripe), o trigger Postgres
-- sync_ai_triggers_on_plan_change não disparou e o enabled continua false.
-- Resultado: trigger-processor nunca encontra o trigger na query .eq('enabled', true).
--
-- Fix:
-- 1. Reabilita ai_qualify_lead para todas as orgs Pro/Business
-- 2. Garante is_system=true em todos (paranoia, migration 069 pode não ter rodado)
-- 3. Insere o trigger para orgs que não têm nenhum (orgs criadas antes da migration 065)

-- ── 1. Reabilita para Pro/Business ────────────────────────────────────────────
UPDATE public.triggers
SET enabled = true
WHERE action_type = 'ai_qualify_lead'
  AND org_id IN (
    SELECT id FROM public.organizations WHERE plan IN ('pro', 'business')
  );

-- ── 2. Garante is_system=true em todos ────────────────────────────────────────
UPDATE public.triggers
SET is_system = true
WHERE action_type = 'ai_qualify_lead';

-- ── 3. Insere para orgs sem nenhum ai_qualify_lead ─────────────────────────────
INSERT INTO public.triggers (
  org_id, name, event_type, conditions,
  action_type, action_payload, actions, enabled, is_system
)
SELECT
  o.id,
  '🤖 Qualificação automática por IA (WhatsApp)',
  'message_received',
  '{}'::jsonb,
  'ai_qualify_lead',
  '{}'::jsonb,
  '[{"action_type":"ai_qualify_lead","action_payload":{}}]'::jsonb,
  CASE WHEN o.plan IN ('pro', 'business') THEN true ELSE false END,
  true
FROM public.organizations o
WHERE NOT EXISTS (
  SELECT 1 FROM public.triggers t
  WHERE t.org_id = o.id AND t.action_type = 'ai_qualify_lead'
);
