-- ─────────────────────────────────────────────────────────────────────────────
-- 162: Pacotes extras de qualificações por IA (top-ups)
--
-- PROBLEMA:
--   Quando a cota semanal de IA acaba (100/500/5000 por plano), as qualificações
--   simplesmente param sem opção de compra. Usuários que precisam de mais volume
--   ficam bloqueados até segunda-feira.
--
-- SOLUÇÃO (espelho do sistema de extra_leads da migration 034):
--   1. Coluna extra_ai_qualifications em organizations (saldo persistente, nunca reseta)
--   2. RPC add_extra_ai_qualifications — chamada pelo stripe-webhook após compra
--   3. RPC deduct_extra_ai_qualifications — chamada pelo stripe-webhook em reembolso
--   4. increment_ai_quota atualizado — fallback para extras quando plano esgota
--   5. get_my_ai_quota atualizado — retorna extra_ai_qualifications no JSON
--
-- ORDEM DE CONSUMO: plano semanal primeiro → extras depois.
-- RESET: extra_ai_qualifications NUNCA reseta — acumula entre semanas.
--
-- Produtos Stripe criados (live):
--   price_1TgFLqDEIM6JilOtaxTDQUPl → 100 qualificações (R$29)
--   price_1TgFNsDEIM6JilOtPHB3he2c → 500 qualificações (R$99)
--   price_1TgFOnDEIM6JilOtz6PglWod → 2.000 qualificações (R$279)
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. Coluna extra_ai_qualifications em organizations
-- ═══════════════════════════════════════════════════════════════════════════

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS extra_ai_qualifications INT NOT NULL DEFAULT 0
    CHECK (extra_ai_qualifications >= 0);


-- ═══════════════════════════════════════════════════════════════════════════
-- 2. add_extra_ai_qualifications — creditado pelo stripe-webhook
--    Idempotente via stripe_processed_events (chave 'ai_topup:' || session_id)
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.add_extra_ai_qualifications(
  p_org_id           UUID,
  p_amount           INT,
  p_stripe_session_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_new_total         INT;
  v_event_key         TEXT;
  v_already_processed BOOLEAN := false;
BEGIN
  -- Validação defensiva
  IF p_amount <= 0 OR p_amount > 100000 THEN
    RAISE EXCEPTION 'Quantidade inválida: %', p_amount
      USING errcode = 'check_violation';
  END IF;

  -- Idempotência: se session_id já foi processada, retorna saldo atual sem creditar
  IF p_stripe_session_id IS NOT NULL AND length(p_stripe_session_id) > 0 THEN
    v_event_key := 'ai_topup:' || p_stripe_session_id;

    BEGIN
      INSERT INTO public.stripe_processed_events (event_key, metadata)
      VALUES (v_event_key, jsonb_build_object('org_id', p_org_id, 'amount', p_amount));
    EXCEPTION WHEN unique_violation THEN
      v_already_processed := true;
    END;

    IF v_already_processed THEN
      SELECT extra_ai_qualifications INTO v_new_total
        FROM public.organizations WHERE id = p_org_id;
      RETURN jsonb_build_object(
        'ok', true,
        'duplicate', true,
        'extra_ai_qualifications', COALESCE(v_new_total, 0)
      );
    END IF;
  END IF;

  -- Lock pessimista para serializar contra decrementos simultâneos
  PERFORM 1 FROM public.organizations WHERE id = p_org_id FOR UPDATE;

  UPDATE public.organizations
     SET extra_ai_qualifications = extra_ai_qualifications + p_amount
   WHERE id = p_org_id
  RETURNING extra_ai_qualifications INTO v_new_total;

  IF v_new_total IS NULL THEN
    RAISE EXCEPTION 'Org não encontrada: %', p_org_id
      USING errcode = 'foreign_key_violation';
  END IF;

  -- Audit trail
  INSERT INTO public.admin_audit_log (admin_id, action, target_org_id, metadata)
  VALUES (
    null,
    'add_extra_ai_qualifications',
    p_org_id,
    jsonb_build_object(
      'amount', p_amount,
      'stripe_session_id', p_stripe_session_id,
      'new_extra_total', v_new_total
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'extra_ai_qualifications', v_new_total
  );
END;
$$;

REVOKE ALL ON FUNCTION public.add_extra_ai_qualifications(UUID, INT, TEXT) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.add_extra_ai_qualifications(UUID, INT, TEXT) TO service_role;


-- ═══════════════════════════════════════════════════════════════════════════
-- 3. deduct_extra_ai_qualifications — acionado em reembolso Stripe
--    UPDATE atômico com GREATEST(0, ...) para evitar saldo negativo
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.deduct_extra_ai_qualifications(
  p_org_id UUID,
  p_amount INT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_new_total INT;
BEGIN
  IF p_amount <= 0 THEN
    RAISE EXCEPTION 'Quantidade inválida: %', p_amount;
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
$$;

REVOKE ALL ON FUNCTION public.deduct_extra_ai_qualifications(UUID, INT) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.deduct_extra_ai_qualifications(UUID, INT) TO service_role;


-- ═══════════════════════════════════════════════════════════════════════════
-- 4. increment_ai_quota — atualizado para consumir extras quando plano esgota
--
-- Lógica:
--   a) Lock FOR UPDATE na organizations (serializa contra add/deduct simultâneos)
--   b) count < limit → UPSERT em ai_weekly_quota (comportamento original)
--   c) count >= limit E extra > 0 → decrementa extra_ai_qualifications
--   d) count >= limit E extra = 0 → ok=false (comportamento original)
--
-- Notificações 80% e 100% referem-se APENAS à cota do plano — não aos extras.
-- Retorna from_extras=true quando consumiu do saldo extra (para log no trigger-processor).
-- ═══════════════════════════════════════════════════════════════════════════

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
  SELECT COALESCE(count, 0), COALESCE(notified_80, false), COALESCE(notified_100, false)
    INTO v_count, v_was_80, v_was_100
  FROM public.ai_weekly_quota
  WHERE org_id = p_org_id AND week_start = v_week_start;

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


-- ═══════════════════════════════════════════════════════════════════════════
-- 5. get_my_ai_quota — retorna extra_ai_qualifications para o frontend
-- ═══════════════════════════════════════════════════════════════════════════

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
  v_count      INT;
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
    'count',                   COALESCE(v_count, 0),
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
