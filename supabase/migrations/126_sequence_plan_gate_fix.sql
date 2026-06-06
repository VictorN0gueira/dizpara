-- Migration 126: Correções de segurança no gate de plano para campanhas de sequência
--
-- Vetores corrigidos:
--   1. get_ready_sequence_steps não verificava plano da org — campanhas de orgs em plano
--      básico com campaign_type != 'sequence' mas com steps em campaign_steps eram
--      processadas normalmente pelo advance-sequence (bypass via INSERT direto em steps).
--   2. Downgrade de plano não pausava campanhas de sequência já em status 'enviando' —
--      o cron continuava processando os steps normalmente.
--
-- Solução: adicionar filtro AND EXISTS (plan IN ('pro', 'business')) em ambas as
-- ramificações do UNION ALL dentro de get_ready_sequence_steps().

CREATE OR REPLACE FUNCTION get_ready_sequence_steps()
RETURNS TABLE (
  id uuid,
  campaign_id uuid,
  org_id uuid,
  step_order integer,
  channel text,
  delay_condition text
)
LANGUAGE sql SECURITY DEFINER
SET search_path = public
AS $$
  -- Step 1: sem predecessor; dispara quando campanha entra em 'enviando'
  SELECT
    cs.id,
    cs.campaign_id,
    cs.org_id,
    cs.step_order,
    cs.channel,
    cs.delay_condition
  FROM campaign_steps cs
  WHERE cs.step_order = 1
    AND cs.status = 'pending'
    AND EXISTS (
      SELECT 1 FROM campaigns c
      WHERE c.id = cs.campaign_id
        AND c.status = 'enviando'
    )
    AND EXISTS (
      SELECT 1 FROM organizations o
      WHERE o.id = cs.org_id
        AND o.plan IN ('pro', 'business')
    )

  UNION ALL

  -- Steps 2+: aguardam o anterior completar (ou ser pulado) + delay_hours
  SELECT
    cs.id,
    cs.campaign_id,
    cs.org_id,
    cs.step_order,
    cs.channel,
    cs.delay_condition
  FROM campaign_steps cs
  JOIN campaign_steps prev_cs ON (
    prev_cs.campaign_id = cs.campaign_id
    AND prev_cs.step_order = cs.step_order - 1
  )
  WHERE
    cs.status = 'pending'
    AND prev_cs.status IN ('completed', 'skipped')
    AND prev_cs.completed_at + (cs.delay_hours || ' hours')::interval <= now()
    AND EXISTS (
      SELECT 1 FROM campaigns c
      WHERE c.id = cs.campaign_id
        AND c.status = 'enviando'
    )
    AND EXISTS (
      SELECT 1 FROM organizations o
      WHERE o.id = cs.org_id
        AND o.plan IN ('pro', 'business')
    );
$$;

REVOKE EXECUTE ON FUNCTION get_ready_sequence_steps() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION get_ready_sequence_steps() FROM anon;
REVOKE EXECUTE ON FUNCTION get_ready_sequence_steps() FROM authenticated;
GRANT EXECUTE ON FUNCTION get_ready_sequence_steps() TO service_role;
