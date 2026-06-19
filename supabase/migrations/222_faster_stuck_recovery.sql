-- =============================================================================
-- Migration 222: Recuperação mais rápida de recipients órfãos
-- Criado em: 2026-06-19
--
-- PROBLEMA: Quando send-whatsapp é morta pelo Supabase (timeout 150s ≈ 2.5 min),
--   recipients ficam em 'processando' e next_batch_at=null. O auto-reset da função
--   claim_campaign_recipients só disparava após 10 minutos — mas a campanha podia
--   levar até ~35 min para ser resgatada (auto-reset 10 min + watchdog 13 min + cron 1 min).
--
-- SOLUÇÃO: Reduzir o auto-reset de 10 min para 4 min em ambas as sobrecargas.
--   - Supabase mata Edge Functions após exatos 150 segundos (~2.5 min).
--   - Um recipient em 'processando' por >4 min é DEFINITIVAMENTE um órfão.
--   - Recovery time agora: até ~15 min (watchdog 13 min + cron 1 min + execução 1 min).
--   - O watchdog (migration 209) também reseta diretamente os recipients >5 min
--     como segunda camada de defesa (adicionado em auto-resume-campaigns).
-- =============================================================================

-- Sobrecarga 1: assinatura básica (4 parâmetros)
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
  UPDATE public.campaign_recipients
  SET status = 'pendente', claimed_at = NULL
  WHERE campaign_id = p_campaign_id
    AND status = 'processando'
    AND claimed_at < NOW() - INTERVAL '4 minutes';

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

-- Sobrecarga 2: assinatura completa com reserva de cota diária (6 parâmetros)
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
AS $$
DECLARE
  v_reserved integer;
BEGIN
  -- Guard de isolamento de org (service_role tem my_org_id() = NULL -> pula)
  IF public.my_org_id() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.campaigns c
    WHERE c.id = p_campaign_id AND c.org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Campanha nao encontrada ou sem permissao';
  END IF;

  -- Reserva de cota diaria (opcional)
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

  -- Reset de orphans: Supabase mata Edge Functions apos 150s (~2.5 min).
  -- Recipients em 'processando' por >4 min sao definitivamente orfaos.
  UPDATE public.campaign_recipients cr
  SET status = 'pendente', claimed_at = NULL
  WHERE cr.campaign_id = p_campaign_id
    AND cr.status = 'processando'
    AND cr.claimed_at < NOW() - INTERVAL '4 minutes';

  -- Claim atomico com SKIP LOCKED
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
