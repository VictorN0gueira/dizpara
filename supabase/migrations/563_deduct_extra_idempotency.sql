-- 563_deduct_extra_idempotency.sql
--
-- Achado HIGH confirmado ao vivo (auditoria 2026-10-02, dentro de
-- BEGIN;/ROLLBACK;): deduct_extra_leads/deduct_extra_ai_qualifications
-- (migrations 112/162) nunca tiveram proteção de idempotência -- diferente
-- de add_extra_leads/add_extra_ai_qualifications (concessão), que usam
-- `stripe_processed_events` com prefixo 'topup:'/'admin_grant:' pra nunca
-- creditar 2x no mesmo client_request_id.
--
-- admin-actions/index.ts (revokeExtraLeads/revokeExtraAiQualifications) já
-- recebe client_request_id do frontend (mesmo campo que grantExtraLeads usa),
-- mas nunca repassava pra RPC de revogação -- um retry manual (timeout de
-- rede, resposta perdida, admin clica "Remover" de novo com os campos ainda
-- preenchidos) deduzia o valor 2x. Nunca fica negativo (GREATEST(0,...) já
-- protegia isso), mas pode descontar mais do que o admin pretendia, sem
-- nenhum log indicando dedução duplicada -- por isso HIGH, não CRITICAL
-- (saturação em 0 e reversível manualmente, mas é uma falha real de
-- idempotência numa ação financeira).
--
-- Fix: mesmo padrão de add_extra_leads, reaproveitando
-- stripe_processed_events (já tratada como tabela genérica de dedup de
-- evento, não exclusiva de Stripe -- add_extra_leads já usa prefixo
-- 'topup:'/'admin_grant:' pra isso). Prefixo 'admin_revoke:' aqui, distinto
-- dos prefixos de concessão, pra nunca colidir no mesmo namespace.
CREATE OR REPLACE FUNCTION public.deduct_extra_leads(p_org_id uuid, p_amount integer, p_idempotency_key text DEFAULT NULL::text)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
AS $function$
DECLARE
  v_event_key text;
  v_already_processed boolean := false;
BEGIN
  IF p_amount <= 0 THEN
    RAISE EXCEPTION 'Quantidade inválida: %', p_amount;
  END IF;

  IF p_idempotency_key IS NOT NULL AND length(p_idempotency_key) > 0 THEN
    v_event_key := 'admin_revoke_leads:' || p_idempotency_key;
    BEGIN
      INSERT INTO public.stripe_processed_events (event_key, metadata)
      VALUES (v_event_key, jsonb_build_object('org_id', p_org_id, 'amount', p_amount));
    EXCEPTION WHEN unique_violation THEN
      v_already_processed := true;
    END;
    IF v_already_processed THEN
      RETURN;
    END IF;
  END IF;

  -- Atômico: nunca reduz abaixo de zero, sem leitura separada
  UPDATE public.organizations
    SET extra_leads = GREATEST(0, COALESCE(extra_leads, 0) - p_amount)
    WHERE id = p_org_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.deduct_extra_ai_qualifications(p_org_id uuid, p_amount integer, p_idempotency_key text DEFAULT NULL::text)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
AS $function$
DECLARE
  v_new_total int;
  v_event_key text;
  v_already_processed boolean := false;
BEGIN
  IF p_amount <= 0 THEN
    RAISE EXCEPTION 'Quantidade inválida: %', p_amount;
  END IF;

  IF p_idempotency_key IS NOT NULL AND length(p_idempotency_key) > 0 THEN
    v_event_key := 'admin_revoke_ai:' || p_idempotency_key;
    BEGIN
      INSERT INTO public.stripe_processed_events (event_key, metadata)
      VALUES (v_event_key, jsonb_build_object('org_id', p_org_id, 'amount', p_amount));
    EXCEPTION WHEN unique_violation THEN
      v_already_processed := true;
    END;
    IF v_already_processed THEN
      SELECT extra_ai_qualifications INTO v_new_total FROM public.organizations WHERE id = p_org_id;
      RETURN jsonb_build_object('ok', true, 'extra_ai_qualifications', coalesce(v_new_total, 0));
    END IF;
  END IF;

  UPDATE public.organizations
     SET extra_ai_qualifications = GREATEST(0, extra_ai_qualifications - p_amount)
   WHERE id = p_org_id
  RETURNING extra_ai_qualifications INTO v_new_total;

  IF v_new_total IS NULL THEN
    RAISE EXCEPTION 'Org não encontrada: %', p_org_id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'extra_ai_qualifications', v_new_total);
END;
$function$;
