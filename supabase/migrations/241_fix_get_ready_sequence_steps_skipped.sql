-- BUG-002: get_ready_sequence_steps não inclui steps cujo predecessor foi 'skipped'
-- Quando um step é pulado (skipped), o próximo step nunca era disparado porque
-- a cláusula WHERE só aceitava prev_cs.status = 'completed'.
-- Fix: aceitar tanto 'completed' quanto 'skipped' como predecessor válido.

CREATE OR REPLACE FUNCTION public.get_ready_sequence_steps()
RETURNS TABLE (id uuid, campaign_id uuid, org_id uuid, step_order integer, channel text, delay_condition text)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $func$
  -- Step 1: no predecessor required
  SELECT cs.id, cs.campaign_id, cs.org_id, cs.step_order, cs.channel, cs.delay_condition
  FROM campaign_steps cs
  JOIN subscriptions sub ON (sub.org_id = cs.org_id AND sub.status IN ('active', 'past_due', 'trialing'))
  WHERE cs.status = 'pending'
    AND cs.step_order = 1
    AND EXISTS (SELECT 1 FROM campaigns c WHERE c.id = cs.campaign_id AND c.status IN ('enviando', 'concluida'))

  UNION ALL

  -- Steps 2+: require previous step completed OR skipped, and delay elapsed
  SELECT cs.id, cs.campaign_id, cs.org_id, cs.step_order, cs.channel, cs.delay_condition
  FROM campaign_steps cs
  JOIN campaign_steps prev_cs ON (prev_cs.campaign_id = cs.campaign_id AND prev_cs.step_order = cs.step_order - 1)
  JOIN subscriptions sub ON (sub.org_id = cs.org_id AND sub.status IN ('active', 'past_due', 'trialing'))
  WHERE cs.status = 'pending'
    AND cs.step_order > 1
    AND prev_cs.status IN ('completed', 'skipped')
    AND prev_cs.completed_at IS NOT NULL
    AND prev_cs.completed_at + (cs.delay_hours || ' hours')::interval <= now()
    AND EXISTS (SELECT 1 FROM campaigns c WHERE c.id = cs.campaign_id AND c.status IN ('enviando', 'concluida'));
$func$;

GRANT EXECUTE ON FUNCTION public.get_ready_sequence_steps() TO service_role;
