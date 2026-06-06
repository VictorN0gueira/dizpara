-- Migration: RPC get_ready_sequence_steps para advance-sequence

-- Busca passos prontos para avançar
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
    AND prev_cs.status = 'completed'
    AND prev_cs.completed_at + (cs.delay_hours || ' hours')::interval <= now()
    AND EXISTS (
      SELECT 1 FROM campaigns c
      WHERE c.id = cs.campaign_id
        AND c.status IN ('enviando', 'concluida')
    );
$$;

REVOKE EXECUTE ON FUNCTION get_ready_sequence_steps() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION get_ready_sequence_steps() FROM anon;
REVOKE EXECUTE ON FUNCTION get_ready_sequence_steps() FROM authenticated;
