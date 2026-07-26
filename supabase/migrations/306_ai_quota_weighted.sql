-- supabase/migrations/306_ai_quota_weighted.sql
-- Fase 7.3 (unificação de cota de IA): permite que increment_ai_quota
-- receba um peso fracionário, pra generate-message e a transcrição Whisper
-- consumirem menos que 1 unidade cheia (chamadas mais baratas que uma
-- qualificação). Chamadores existentes (sem o novo parâmetro) continuam
-- incrementando exatamente 1 — comportamento idêntico ao de hoje.
--
-- IMPORTANTE: increment_ai_quota(uuid) e increment_ai_quota(uuid, numeric)
-- são funções DISTINTAS pra Postgres (overload por assinatura). Por isso
-- fazemos DROP explícito da versão de 1 argumento antes de criar a nova —
-- senão as duas ficam coexistindo e chamadas antigas continuariam batendo
-- na versão sem peso, nunca notificando 80%/100% pros novos consumidores.

DROP FUNCTION IF EXISTS public.increment_ai_quota(uuid);

ALTER TABLE public.ai_weekly_quota
  ALTER COLUMN count TYPE NUMERIC(10,2),
  ALTER COLUMN count SET DEFAULT 0;

CREATE OR REPLACE FUNCTION public.increment_ai_quota(p_org_id UUID, p_weight NUMERIC DEFAULT 1)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan        TEXT;
  v_limit       INT;
  v_extras      INT;
  v_count       NUMERIC(10,2);
  v_week_start  DATE;
  v_was_80      BOOLEAN;
  v_was_100     BOOLEAN;
  v_cross_80    BOOLEAN := false;
  v_cross_100   BOOLEAN := false;
  v_from_extras BOOLEAN := false;
BEGIN
  v_week_start := date_trunc('week', CURRENT_DATE)::DATE;

  -- Lock pessimista: serializa contra add_extra_ai_qualifications e deduct simultâneos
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

  -- v_count é o estado ANTES de incrementar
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

  ELSIF v_extras > 0 THEN
    UPDATE public.organizations
       SET extra_ai_qualifications = extra_ai_qualifications - 1
     WHERE id = p_org_id;
    v_extras      := v_extras - 1;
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

-- get_my_ai_quota (RPC de leitura pro frontend) — v_count passa a ser
-- NUMERIC internamente, mas o campo 'count' retornado continua um inteiro
-- arredondado, pra não mudar a exibição em /billing e no Header.
CREATE OR REPLACE FUNCTION public.get_my_ai_quota()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id     UUID;
  v_plan       TEXT;
  v_extras     INT;
  v_limit      INT;
  v_count      NUMERIC(10,2);
  v_week_start DATE;
  v_week_end   DATE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Não autenticado';
  END IF;

  SELECT org_id INTO v_org_id FROM profiles WHERE id = auth.uid();
  IF v_org_id IS NULL THEN RAISE EXCEPTION 'Perfil não encontrado'; END IF;

  SELECT plan, extra_ai_qualifications
    INTO v_plan, v_extras
  FROM public.organizations WHERE id = v_org_id;

  v_limit      := ai_quota_limit_for_plan(COALESCE(v_plan, 'inicial'));
  v_week_start := date_trunc('week', CURRENT_DATE)::DATE;
  v_week_end   := v_week_start + 6;

  SELECT COALESCE(count, 0) INTO v_count
    FROM public.ai_weekly_quota
   WHERE org_id = v_org_id AND week_start = v_week_start;

  RETURN jsonb_build_object(
    'count',                   ROUND(COALESCE(v_count, 0))::INT,
    'limit',                   v_limit,
    'plan',                    COALESCE(v_plan, 'inicial'),
    'pct',                     CASE WHEN v_limit > 0
                                 THEN LEAST(ROUND((COALESCE(v_count, 0)::NUMERIC / v_limit) * 100), 100)
                                 ELSE 0
                               END,
    'week_start',              v_week_start::TEXT,
    'week_end',                v_week_end::TEXT,
    'resets_in',               (v_week_start + 7 - CURRENT_DATE),
    'extra_ai_qualifications', COALESCE(v_extras, 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_ai_quota() FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_my_ai_quota() TO authenticated;
