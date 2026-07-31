-- ─────────────────────────────────────────────────────────────────────────────
-- 376: Corrige increment_lead_score para saturar em 100
--
-- PROBLEMA (Ultimate Code Review, achado 7.1 — CRÍTICO):
--   increment_lead_score (migration 042) só protege o piso (GREATEST(0, ...)),
--   nunca o teto. leads.lead_score tem CHECK (lead_score <= 100) desde a
--   migration 030. Um lead com score 90 que recebe um sinal de +15 (ex.: abrir
--   e-mail) faz o UPDATE tentar gravar 105 -> 23514 (check_violation).
--
--   O erro é engolido silenciosamente pelos chamadores: track/index.ts chama
--   via Promise.all([sb.rpc(...), ...]) sem checar `.error`, e o SDK do
--   supabase-js resolve o builder com {data:null, error} em vez de rejeitar a
--   Promise — o Promise.all nunca lança. Resultado: os sinais comportamentais
--   PARAM DE CONTAR exatamente nos leads mais quentes (os que mais abrem/
--   clicam), sem nenhum log de erro visível.
--
-- FIX:
--   Satura em [0, 100] com GREATEST/LEAST, espelhando exatamente o CHECK da
--   tabela. Mesma assinatura, mesmo comportamento pra deltas que não estourem.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.increment_lead_score(
  p_lead_id UUID,
  p_delta   INTEGER,
  p_factor  TEXT DEFAULT ''
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.leads
  SET lead_score = LEAST(100, GREATEST(0, COALESCE(lead_score, 0) + p_delta))
  WHERE id = p_lead_id;
$$;

GRANT EXECUTE ON FUNCTION public.increment_lead_score(UUID, INTEGER, TEXT) TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- Achado 7.9 (ALTO): increment_ai_quota (migration 306) debita o peso inteiro
-- dos extras assim que `v_extras > 0`, sem checar se o saldo é SUFICIENTE pra
-- cobrir p_weight. organizations.extra_ai_qualifications tem
-- CHECK (>= 0) — saldo 0.2 debitando peso 1 tenta gravar -0.8, e a função
-- inteira morre com 23514 em vez de devolver 'quota_exceeded' limpo (o
-- chamador NÃO recebe um JSON de erro tratável, recebe uma exceção de banco).
--
-- FIX: só entra no ramo de extras quando o saldo cobre o peso inteiro
-- (v_extras >= p_weight). Saldo insuficiente cai no ramo 'quota_exceeded'
-- existente, exatamente como saldo zero já fazia.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.increment_ai_quota(p_org_id UUID, p_weight NUMERIC DEFAULT 1)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan        TEXT;
  v_limit       INT;
  v_extras      NUMERIC(10,2);
  v_count       NUMERIC(10,2);
  v_week_start  DATE;
  v_was_80      BOOLEAN;
  v_was_100     BOOLEAN;
  v_cross_80    BOOLEAN := false;
  v_cross_100   BOOLEAN := false;
  v_from_extras BOOLEAN := false;
BEGIN
  v_week_start := date_trunc('week', CURRENT_DATE)::DATE;

  SELECT plan, extra_ai_qualifications
    INTO v_plan, v_extras
  FROM public.organizations
  WHERE id = p_org_id
  FOR UPDATE;

  IF v_plan IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'org_not_found', 'count', 0, 'limit', 0);
  END IF;

  v_limit := ai_quota_limit_for_plan(v_plan);

  IF v_limit = 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'plan_not_allowed', 'count', 0, 'limit', 0, 'plan', v_plan);
  END IF;

  SELECT COALESCE(count, 0), COALESCE(notified_80, false), COALESCE(notified_100, false)
    INTO v_count, v_was_80, v_was_100
  FROM public.ai_weekly_quota
  WHERE org_id = p_org_id AND week_start = v_week_start;

  v_count   := COALESCE(v_count,  0);
  v_was_80  := COALESCE(v_was_80,  false);
  v_was_100 := COALESCE(v_was_100, false);

  IF v_count < v_limit THEN
    INSERT INTO public.ai_weekly_quota (org_id, week_start, count, notified_80, notified_100)
      VALUES (p_org_id, v_week_start, p_weight, false, false)
      ON CONFLICT (org_id, week_start) DO UPDATE
        SET count = ai_weekly_quota.count + p_weight
      RETURNING count, notified_80, notified_100
        INTO v_count, v_was_80, v_was_100;

    IF v_count >= FLOOR(v_limit * 0.8)::INT AND NOT v_was_80 THEN
      UPDATE public.ai_weekly_quota SET notified_80 = true
        WHERE org_id = p_org_id AND week_start = v_week_start;
      v_cross_80 := true;
    END IF;

    IF v_count >= v_limit AND NOT v_was_100 THEN
      UPDATE public.ai_weekly_quota SET notified_100 = true
        WHERE org_id = p_org_id AND week_start = v_week_start;
      v_cross_100 := true;
    END IF;

  ELSIF v_extras >= p_weight THEN
    -- Fix 7.9: era `v_extras > 0` — deixava passar saldo insuficiente pro peso pedido.
    UPDATE public.organizations
       SET extra_ai_qualifications = GREATEST(0, extra_ai_qualifications - p_weight)
     WHERE id = p_org_id;
    v_extras      := v_extras - p_weight;
    v_from_extras := true;

  ELSE
    IF NOT v_was_100 THEN
      UPDATE public.ai_weekly_quota SET notified_100 = true
        WHERE org_id = p_org_id AND week_start = v_week_start;
      v_cross_100 := true;
    END IF;

    RETURN jsonb_build_object(
      'ok',          false,
      'reason',      'quota_exceeded',
      'count',       v_count,
      'limit',       v_limit,
      'plan',        v_plan,
      'week_start',  v_week_start::TEXT,
      'notify_100',  v_cross_100,
      'from_extras', false,
      'extra_remaining', v_extras
    );
  END IF;

  RETURN jsonb_build_object(
    'ok',              true,
    'count',           v_count,
    'limit',           v_limit,
    'plan',            v_plan,
    'week_start',      v_week_start::TEXT,
    'notify_80',       v_cross_80,
    'notify_100',      v_cross_100,
    'from_extras',     v_from_extras,
    'extra_remaining', v_extras
  );
END;
$$;

REVOKE ALL ON FUNCTION public.increment_ai_quota(UUID, NUMERIC) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.increment_ai_quota(UUID, NUMERIC) TO service_role;
