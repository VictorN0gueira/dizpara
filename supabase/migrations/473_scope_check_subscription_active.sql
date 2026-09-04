-- Migration 473 — Corrige de vez o achado do agente de segurança sobre
-- check_subscription_active(uuid): a migration 470 revogou EXECUTE de
-- `authenticated` nessa função (junto com outras 18), mas isso quebrou a
-- produção ao vivo — collect-leads (e ~12 outras functions) chamam
-- requireActiveSubscription() usando a SESSÃO DO PRÓPRIO USUÁRIO (não
-- service_role) quando é uma ação disparada pelo cliente, não um cron
-- interno. Confirmado o incidente ao vivo (2026-09-04): todo cliente real
-- ficou impedido de buscar leads ("Erro ao verificar assinatura") até o
-- GRANT ser restaurado manualmente como hotfix.
--
-- Esta migration mantém o GRANT pra `authenticated` (necessário pro
-- funcionamento real) mas fecha o problema ORIGINAL que motivou a
-- migration 470 revogar isso — a função aceitava QUALQUER p_org_id sem
-- checar se pertence ao chamador, virando um oráculo de status de
-- assinatura de qualquer organização pra qualquer usuário autenticado.
--
-- Fix: quando a chamada vem de um usuário real (auth.uid() não nulo, ou
-- seja, passou pelo PostgREST com um JWT — nunca acontece em chamadas
-- service_role, que não têm contexto de usuário), só permite consultar a
-- PRÓPRIA org (my_org_id() = p_org_id). Qualquer tentativa de consultar
-- outra org retorna 'no_subscription' — a mesma resposta genérica já usada
-- pra org inexistente, sem vazar nenhuma informação distinguível sobre a
-- org alvo. Chamadas service_role (auth.uid() IS NULL) continuam
-- irrestritas, como sempre foram — nunca passam pelo PostgREST/JWT.

CREATE OR REPLACE FUNCTION public.check_subscription_active(p_org_id uuid)
RETURNS text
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
  -- Achado de segurança (2026-09-04): chamada de usuário real (com JWT)
  -- só pode consultar a PRÓPRIA org — nunca serviu de propósito legítimo
  -- consultar outra, e sem essa checagem virava um oráculo de assinatura
  -- de qualquer organização pra qualquer conta autenticada.
  IF auth.uid() IS NOT NULL AND public.my_org_id() IS DISTINCT FROM p_org_id THEN
    RETURN 'no_subscription';
  END IF;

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

-- Confirma explicitamente o GRANT pra authenticated (já restaurado como
-- hotfix manual durante o incidente — reafirma aqui pra ficar no histórico
-- de migrations, não só num UPDATE manual via SSH) e mantém service_role.
GRANT EXECUTE ON FUNCTION public.check_subscription_active(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.check_subscription_active(uuid) FROM PUBLIC, anon;
