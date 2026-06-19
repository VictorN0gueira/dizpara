-- Remove overloads antigos que causavam ambiguidade e recria a funcao unica
-- correta. O bug era duplo:
-- 1. Existiam 4 overloads com mesmo nome -> PostgreSQL nao sabia qual chamar
-- 2. RETURNS TABLE(id uuid, ...) criava variavel local "id" que colidia com
--    campaigns.id no WHERE interno ("column reference 'id' is ambiguous")
--
-- Solucao: uma unica funcao com aliases explicitamente qualificados (c.id).

DROP FUNCTION IF EXISTS public.claim_campaign_recipients(uuid, integer);
DROP FUNCTION IF EXISTS public.claim_campaign_recipients(uuid, integer, uuid);
DROP FUNCTION IF EXISTS public.claim_campaign_recipients(uuid, integer, uuid, uuid);

CREATE OR REPLACE FUNCTION public.claim_campaign_recipients(
  p_campaign_id  uuid,
  p_batch_size   integer,
  p_step_id      uuid    DEFAULT NULL,
  p_instance_id  uuid    DEFAULT NULL,
  p_daily_limit  integer DEFAULT NULL,
  p_today        date    DEFAULT NULL
)
RETURNS TABLE (id uuid, lead_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_reserved integer;
BEGIN
  IF public.my_org_id() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.campaigns c
    WHERE c.id = p_campaign_id AND c.org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Campanha nao encontrada ou sem permissao';
  END IF;

  IF p_instance_id IS NOT NULL AND p_daily_limit IS NOT NULL AND p_today IS NOT NULL THEN
    INSERT INTO public.instance_daily_quotas (instance_id, quota_date, reserved)
    VALUES (p_instance_id, p_today, p_batch_size)
    ON CONFLICT (instance_id, quota_date) DO UPDATE
      SET reserved = public.instance_daily_quotas.reserved + p_batch_size
    WHERE public.instance_daily_quotas.reserved < p_daily_limit
    RETURNING public.instance_daily_quotas.reserved INTO v_reserved;

    IF v_reserved IS NULL THEN
      RETURN;
    END IF;
  END IF;

  UPDATE public.campaign_recipients cr
  SET status = 'pendente', claimed_at = NULL
  WHERE cr.campaign_id = p_campaign_id
    AND cr.status = 'processando'
    AND cr.claimed_at < NOW() - INTERVAL '10 minutes';

  RETURN QUERY
  WITH to_claim AS (
    SELECT cr.id
    FROM public.campaign_recipients cr
    WHERE cr.campaign_id = p_campaign_id
      AND cr.status = 'pendente'
      AND (cr.retry_after IS NULL OR cr.retry_after <= NOW())
      AND (p_step_id IS NULL OR cr.step_id = p_step_id)
      AND (p_instance_id IS NULL OR cr.whatsapp_instance_id = p_instance_id)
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
$function$;
