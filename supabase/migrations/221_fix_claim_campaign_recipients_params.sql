-- Adiciona p_step_id e p_instance_id como parâmetros opcionais na função
-- claim_campaign_recipients. O código send-whatsapp passa esses valores mas
-- a função estava definida sem eles, causando erro 500 "Failed to claim recipients".
CREATE OR REPLACE FUNCTION public.claim_campaign_recipients(
  p_campaign_id  uuid,
  p_batch_size   integer,
  p_step_id      uuid    DEFAULT NULL,
  p_instance_id  uuid    DEFAULT NULL
)
RETURNS TABLE (id uuid, lead_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  -- Cleanup: reset 'processando' orphans (edge function crashou/timeout > 10 min)
  UPDATE public.campaign_recipients
  SET status = 'pendente', claimed_at = NULL
  WHERE campaign_id = p_campaign_id
    AND status = 'processando'
    AND claimed_at < NOW() - INTERVAL '10 minutes';

  -- Atomic claim: marca como 'processando' usando FOR UPDATE SKIP LOCKED.
  RETURN QUERY
  WITH to_claim AS (
    SELECT cr.id
    FROM public.campaign_recipients cr
    WHERE cr.campaign_id = p_campaign_id
      AND cr.status = 'pendente'
    ORDER BY cr.id
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.campaign_recipients cr
  SET status     = 'processando',
      claimed_at = NOW()
  FROM to_claim
  WHERE cr.id = to_claim.id
  RETURNING cr.id, cr.lead_id;
END;
$$;
