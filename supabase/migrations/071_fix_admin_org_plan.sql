-- Migration 071: Corrige plano de orgs admin que têm leads_limit customizado
--
-- Problema: orgs criadas pelo dono da plataforma para testes têm plan='inicial'
-- mas leads_limit manualmente configurado acima dos limites padrão (pro=6000,
-- business=15000). A action ai_qualify_lead verifica organizations.plan em tempo
-- real e retorna early para plan='inicial', bloqueando qualificação mesmo com o
-- trigger habilitado.
--
-- Critério seguro de "org admin sem billing":
--   - plan = 'inicial' (nunca foi upgradeado normalmente)
--   - leads_limit > 6000 (acima do pro padrão — evidência de ajuste manual)
--   - Sem subscription Stripe ativa/trial (não é cliente pagante que fez downgrade)

-- ── 1. Upgrade para 'pro' ─────────────────────────────────────────────────────
UPDATE public.organizations
SET plan = 'pro'
WHERE plan = 'inicial'
  AND leads_limit > 6000
  AND NOT EXISTS (
    SELECT 1 FROM public.subscriptions s
    WHERE s.org_id = organizations.id
      AND s.status IN ('active', 'trialing', 'past_due')
  );

-- ── 2. Reabilita trigger ai_qualify_lead para orgs recém-upgradeadas ──────────
UPDATE public.triggers t
SET enabled = true
WHERE t.action_type = 'ai_qualify_lead'
  AND EXISTS (
    SELECT 1 FROM public.organizations o
    WHERE o.id = t.org_id
      AND o.plan = 'pro'
      AND o.leads_limit > 6000
  );

-- ── 3. Insere o trigger para orgs que ainda não têm (caso o step 1 criou novas pro) ──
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
  true,
  true
FROM public.organizations o
WHERE o.plan IN ('pro', 'business')
  AND NOT EXISTS (
    SELECT 1 FROM public.triggers t
    WHERE t.org_id = o.id AND t.action_type = 'ai_qualify_lead'
  );
