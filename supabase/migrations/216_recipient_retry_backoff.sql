-- =============================================================================
-- Migration 216: Backoff exponencial para retry de destinatários
-- Criado em: 2026-06-17
--
-- Problema: quando isRetryEligible retorna true, o destinatário volta para
-- 'pendente' imediatamente. Para erros rate_limited / instance_disconnected
-- isso cria loop agressivo de tentativas que piora o problema original.
--
-- Solução: campo retry_after (timestamptz). Ao mover para 'pendente' em caso
-- de erro transitório, a edge function deve setar retry_after = NOW() + delay
-- onde delay = 2^retry_count * 60s (60s, 120s, 240s).
-- claim_campaign_recipients passa a filtrar retry_after <= NOW().
-- =============================================================================

BEGIN;

-- 1. Adicionar coluna retry_after em campaign_recipients
ALTER TABLE public.campaign_recipients
  ADD COLUMN IF NOT EXISTS retry_after timestamptz;

COMMENT ON COLUMN public.campaign_recipients.retry_after IS
  'Timestamp a partir do qual este destinatário pode ser reivindicado novamente. '
  'NULL = disponível imediatamente. Usado para implementar backoff exponencial: '
  'retry 1 → +60s, retry 2 → +120s, retry 3 → +240s. '
  'Calculado pela edge function ao mover status para pendente após erro transitório.';

-- 2. Índice para que claim_campaign_recipients filtre retry_after eficientemente
CREATE INDEX IF NOT EXISTS campaign_recipients_retry_after_idx
  ON public.campaign_recipients (campaign_id, status, retry_after)
  WHERE status = 'pendente';

-- 3. Atualizar claim_campaign_recipients para respeitar retry_after
CREATE OR REPLACE FUNCTION public.claim_campaign_recipients(
  p_campaign_id  uuid,
  p_batch_size   int,
  p_step_id      uuid    DEFAULT NULL,
  p_instance_id  uuid    DEFAULT NULL,
  p_daily_limit  integer DEFAULT NULL,
  p_today        date    DEFAULT NULL
)
RETURNS TABLE(id uuid, lead_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reserved integer;
BEGIN
  -- Guard de isolamento de org (service_role tem my_org_id() = NULL → pula)
  IF public.my_org_id() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE id = p_campaign_id AND org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Campanha não encontrada ou sem permissão';
  END IF;

  -- Reserva atômica de cota em um único statement.
  -- O WHERE guard garante que só incrementa se ainda há espaço.
  -- Se outro worker já preencheu a cota, o WHERE falha, RETURNING não retorna
  -- nenhuma linha e v_reserved fica NULL → retornamos sem claims.
  IF p_instance_id IS NOT NULL AND p_daily_limit IS NOT NULL AND p_today IS NOT NULL THEN
    INSERT INTO public.instance_daily_quotas (instance_id, quota_date, reserved)
    VALUES (p_instance_id, p_today, p_batch_size)
    ON CONFLICT (instance_id, quota_date) DO UPDATE
      SET reserved = public.instance_daily_quotas.reserved + p_batch_size
    WHERE public.instance_daily_quotas.reserved < p_daily_limit
    RETURNING reserved INTO v_reserved;

    -- v_reserved IS NULL significa que o WHERE falhou: limite diário atingido
    IF v_reserved IS NULL THEN
      RETURN;
    END IF;
  END IF;

  -- Reset de orphans (processando > 10min → pendente)
  UPDATE public.campaign_recipients
  SET status = 'pendente', claimed_at = NULL
  WHERE campaign_id = p_campaign_id
    AND status = 'processando'
    AND claimed_at < NOW() - INTERVAL '10 minutes';

  -- Claim atômico com SKIP LOCKED.
  -- Respeita retry_after: só reivindica destinatários cujo delay de backoff expirou.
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
$$;

REVOKE EXECUTE ON FUNCTION public.claim_campaign_recipients(uuid, int, uuid, uuid, integer, date)
  FROM anon, authenticated, PUBLIC;

GRANT EXECUTE ON FUNCTION public.claim_campaign_recipients(uuid, int, uuid, uuid, integer, date)
  TO service_role;

COMMIT;
