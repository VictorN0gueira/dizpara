-- ─────────────────────────────────────────────────────────────────────────────
-- 106: Gate de assinatura no backend
-- Problema: edge functions não verificam se o org tem assinatura ativa.
-- Atacante com JWT válido pode chamar APIs diretamente sem pagar.
-- Solução: RPC SECURITY DEFINER que edge functions chamam antes de qualquer ação.
-- ─────────────────────────────────────────────────────────────────────────────

-- Função principal: verifica se org tem assinatura ativa
-- Retorna 'ok' se pode usar, ou o motivo do bloqueio
CREATE OR REPLACE FUNCTION public.check_subscription_active(p_org_id UUID)
RETURNS TEXT  -- 'ok' | 'no_subscription' | 'payment_overdue' | 'suspended' | 'canceled'
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status           TEXT;
  v_grace_end        TIMESTAMPTZ;
  v_stripe_sub_id    TEXT;
  v_org_suspended    BOOLEAN;
BEGIN
  -- Verifica se org existe e não está suspensa
  SELECT COALESCE(suspended_at IS NOT NULL, false)
    INTO v_org_suspended
    FROM organizations WHERE id = p_org_id;

  IF v_org_suspended IS NULL THEN
    RETURN 'no_subscription'; -- org não encontrada
  END IF;

  IF v_org_suspended THEN
    RETURN 'suspended';
  END IF;

  -- Busca assinatura da org
  SELECT status, grace_period_end, stripe_subscription_id
    INTO v_status, v_grace_end, v_stripe_sub_id
    FROM subscriptions
    WHERE org_id = p_org_id
    LIMIT 1;

  -- Sem assinatura: novo usuário que ainda não assinou
  IF v_status IS NULL THEN
    RETURN 'no_subscription';
  END IF;

  -- Plano ativo: tudo OK
  IF v_status = 'active' THEN
    RETURN 'ok';
  END IF;

  -- Trial com subscription Stripe real: OK
  IF v_status = 'trialing' AND v_stripe_sub_id IS NOT NULL THEN
    RETURN 'ok';
  END IF;

  -- Trial sem Stripe (estado inicial após signup): precisa assinar
  IF v_status = 'trialing' AND v_stripe_sub_id IS NULL THEN
    RETURN 'no_subscription';
  END IF;

  -- Inadimplente dentro do grace period: ainda OK
  IF v_status = 'past_due' AND v_grace_end IS NOT NULL AND v_grace_end > NOW() THEN
    RETURN 'ok';
  END IF;

  -- Inadimplente com grace expirado
  IF v_status = 'past_due' THEN
    RETURN 'payment_overdue';
  END IF;

  -- Cancelado, unpaid, paused
  RETURN 'canceled';
END;
$$;

REVOKE ALL ON FUNCTION public.check_subscription_active(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_subscription_active(UUID) TO service_role;

-- ─── Índice para performance ────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_subscriptions_org_id_status
  ON public.subscriptions (org_id, status);
