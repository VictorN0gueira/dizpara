-- ─────────────────────────────────────────────────────────────────────────────
-- 098: Novos limites de plano — email configs e WhatsApp instances
-- Starter: 2 emails, 1 WA  |  Pro: 5 emails, 3 WA  |  Business: 10 emails, 5 WA
-- IMPORTANTE: manter em sync com src/contexts/OrgContext.tsx
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.plan_resource_limit(
  p_plan     TEXT,
  p_resource TEXT
) RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN p_resource = 'email_configs' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 10
        ELSE 1
      END
    WHEN p_resource = 'whatsapp_instances' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 5
        ELSE 0
      END
    ELSE 0
  END;
$$;
