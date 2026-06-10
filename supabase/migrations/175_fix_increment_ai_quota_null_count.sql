-- ─────────────────────────────────────────────────────────────────────────────
-- 175: Corrige bug crítico em increment_ai_quota — NULL silencioso bloqueia IA
--
-- PROBLEMA:
--   Quando não existe row em ai_weekly_quota para a semana atual, o PostgreSQL
--   deixa as variáveis v_count/v_was_80/v_was_100 como NULL após o SELECT INTO
--   (comportamento correto do PL/pgSQL: sem row = sem atribuição).
--
--   A condição `IF v_count < v_limit` então avalia como `NULL < 5000 = NULL`,
--   que em PL/pgSQL é tratado como FALSE. O bloco UPSERT é pulado, o código
--   cai no ELSE e retorna ok=false, reason='quota_exceeded' — mesmo com
--   ZERO qualificações usadas naquela semana.
--
-- EFEITO:
--   Todo o agente qualificador fica bloqueado para uma org se a semana começar
--   sem row em ai_weekly_quota (ex: org nova, primeira mensagem da semana,
--   ou após limpeza manual da tabela). O trigger até executa (run_count sobe)
--   mas o RPC retorna quota_exceeded antes de inserir qualquer linha.
--
-- FIX:
--   Inicializar v_count := 0, v_was_80 := false, v_was_100 := false
--   no DECLARE block. Assim, se o SELECT não encontra row, os valores
--   padrão corretos são mantidos e a comparação `0 < v_limit` é TRUE.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.increment_ai_quota(p_org_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan        TEXT;
  v_limit       INT;
  v_extras      INT;
  v_count       INT;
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

  -- Lê contagem atual desta semana (sem lock separado — organizations já está locked)
  -- NOTA: SELECT INTO com zero rows sobrescreve variáveis com NULL mesmo que tenham
  -- valores iniciais no DECLARE. Por isso usamos COALESCE explícito APÓS o SELECT.
  SELECT COALESCE(count, 0), COALESCE(notified_80, false), COALESCE(notified_100, false)
    INTO v_count, v_was_80, v_was_100
  FROM public.ai_weekly_quota
  WHERE org_id = p_org_id AND week_start = v_week_start;

  -- Garantir defaults quando não existe row (SELECT INTO com 0 rows → NULL nas variáveis)
  v_count  := COALESCE(v_count,  0);
  v_was_80  := COALESCE(v_was_80,  false);
  v_was_100 := COALESCE(v_was_100, false);

  -- v_count é o estado ANTES de incrementar
  IF v_count < v_limit THEN
    -- Ainda dentro do plano: UPSERT atômico na tabela semanal
    INSERT INTO public.ai_weekly_quota (org_id, week_start, count, notified_80, notified_100)
      VALUES (p_org_id, v_week_start, 1, false, false)
      ON CONFLICT (org_id, week_start) DO UPDATE
        SET count = ai_weekly_quota.count + 1
      RETURNING count, notified_80, notified_100
        INTO v_count, v_was_80, v_was_100;

    -- Detecta cruzamento de 80% (v_count é o novo valor após incremento)
    IF v_count >= FLOOR(v_limit * 0.8)::INT AND NOT v_was_80 THEN
      UPDATE public.ai_weekly_quota SET notified_80 = true
        WHERE org_id = p_org_id AND week_start = v_week_start;
      v_cross_80 := true;
    END IF;

    -- Detecta cruzamento de 100% (plan esgotou neste incremento)
    IF v_count >= v_limit AND NOT v_was_100 THEN
      UPDATE public.ai_weekly_quota SET notified_100 = true
        WHERE org_id = p_org_id AND week_start = v_week_start;
      v_cross_100 := true;
    END IF;

  ELSIF v_extras > 0 THEN
    -- Plano esgotado mas tem extras: consome 1 do saldo persistente
    UPDATE public.organizations
       SET extra_ai_qualifications = extra_ai_qualifications - 1
     WHERE id = p_org_id;
    v_extras      := v_extras - 1;
    v_from_extras := true;

  ELSE
    -- Plano esgotado e sem extras
    -- Detecta notificação de 100% se ainda não foi enviada (edgecase: chamada após esgotamento)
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

REVOKE ALL ON FUNCTION public.increment_ai_quota(UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.increment_ai_quota(UUID) TO service_role;
