-- ─────────────────────────────────────────────────────────────────────────────
-- 111: Corrige expiração de admin trials em check_subscription_active
--
-- PROBLEMA:
--   A função check_subscription_active verifica
--   "status = 'trialing' AND stripe_subscription_id IS NOT NULL → retorna 'ok'"
--   sem checar current_period_end. Admin trials usam o sentinela
--   'admin_trial_<orgId>_<timestamp>' como stripe_subscription_id (não-null)
--   para passar o gate de assinatura no OrgContext. Como a função não verifica
--   o prazo, um trial de 7 dias concedido pelo admin NUNCA expira automaticamente
--   — o org mantém acesso indefinidamente até intervenção manual.
--
-- SOLUÇÃO:
--   Para subscriptions trialing onde stripe_subscription_id começa com
--   'admin_trial_' (sentinela de trial manual), verifica current_period_end.
--   Se já passou, retorna 'no_subscription' para forçar upgrade.
--   Trials Stripe reais (sub_id real) continuam dependendo do webhook
--   customer.subscription.deleted para expirar — não altera esse fluxo.
-- ─────────────────────────────────────────────────────────────────────────────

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
  v_period_end       TIMESTAMPTZ;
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

  -- Busca assinatura da org (inclui current_period_end para checar expiração)
  SELECT status, grace_period_end, stripe_subscription_id, current_period_end
    INTO v_status, v_grace_end, v_stripe_sub_id, v_period_end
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

  -- Trial com subscription Stripe real: OK (Stripe webhook cuida da expiração)
  -- Trial com sentinela admin ('admin_trial_...'): verifica current_period_end
  IF v_status = 'trialing' AND v_stripe_sub_id IS NOT NULL THEN
    -- Admin trial expirado: current_period_end no passado
    IF v_stripe_sub_id LIKE 'admin_trial_%'
       AND v_period_end IS NOT NULL
       AND v_period_end < NOW() THEN
      RETURN 'no_subscription';
    END IF;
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

  -- Cancelado, unpaid, paused, canceling
  RETURN 'canceled';
END;
$$;

REVOKE ALL ON FUNCTION public.check_subscription_active(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_subscription_active(UUID) TO service_role;
