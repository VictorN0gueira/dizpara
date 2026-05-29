-- ─────────────────────────────────────────────────────────────────────────────
-- 099: Quota de IA — migrar de DIÁRIA para SEMANAL
-- Starter: 100/semana  |  Pro: 500/semana  |  Business: 5000/semana
-- A semana começa na segunda-feira UTC (date_trunc('week', CURRENT_DATE))
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Nova tabela de quota semanal
CREATE TABLE IF NOT EXISTS public.ai_weekly_quota (
  org_id      UUID    NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  week_start  DATE    NOT NULL,  -- segunda-feira da semana (date_trunc('week'))
  count       INTEGER NOT NULL DEFAULT 0,
  notified_80  BOOLEAN NOT NULL DEFAULT false,
  notified_100 BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (org_id, week_start)
);

-- RLS: apenas service_role pode acessar diretamente
ALTER TABLE public.ai_weekly_quota ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "service_role_ai_weekly_quota" ON public.ai_weekly_quota;
CREATE POLICY "service_role_ai_weekly_quota" ON public.ai_weekly_quota
  USING (auth.role() = 'service_role');

-- 2. Limite por plano (semanal)
CREATE OR REPLACE FUNCTION public.ai_quota_limit_for_plan(p_plan TEXT)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_plan
    WHEN 'business' THEN 5000
    WHEN 'pro'      THEN  500
    WHEN 'inicial'  THEN  100
    ELSE                    0
  END;
$$;

-- 3. Função principal de incremento — SECURITY DEFINER, lê plano do banco
CREATE OR REPLACE FUNCTION public.increment_ai_quota(p_org_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan       TEXT;
  v_limit      INTEGER;
  v_count      INTEGER;
  v_week_start DATE;
  v_was_80     BOOLEAN;
  v_was_100    BOOLEAN;
  v_cross_80   BOOLEAN := false;
  v_cross_100  BOOLEAN := false;
BEGIN
  -- Semana atual começa na segunda-feira
  v_week_start := date_trunc('week', CURRENT_DATE)::DATE;

  -- Plano lido diretamente no banco — nunca aceito como parâmetro
  SELECT plan INTO v_plan FROM organizations WHERE id = p_org_id;
  IF v_plan IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'org_not_found', 'count', 0, 'limit', 0);
  END IF;

  v_limit := ai_quota_limit_for_plan(v_plan);

  IF v_limit = 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'plan_not_allowed', 'count', 0, 'limit', 0, 'plan', v_plan);
  END IF;

  -- Upsert atômico na tabela semanal
  INSERT INTO ai_weekly_quota (org_id, week_start, count, notified_80, notified_100)
    VALUES (p_org_id, v_week_start, 1, false, false)
    ON CONFLICT (org_id, week_start) DO UPDATE
      SET count = ai_weekly_quota.count + 1
    RETURNING count, notified_80, notified_100
      INTO v_count, v_was_80, v_was_100;

  -- Detecta cruzamento de 80%
  IF v_count >= FLOOR(v_limit * 0.8)::INTEGER AND NOT v_was_80 THEN
    UPDATE ai_weekly_quota SET notified_80 = true
      WHERE org_id = p_org_id AND week_start = v_week_start;
    v_cross_80 := true;
  END IF;

  -- Detecta cruzamento de 100%
  IF v_count > v_limit AND NOT v_was_100 THEN
    UPDATE ai_weekly_quota SET notified_100 = true
      WHERE org_id = p_org_id AND week_start = v_week_start;
    v_cross_100 := true;
  END IF;

  RETURN jsonb_build_object(
    'ok',         v_count <= v_limit,
    'count',      v_count,
    'limit',      v_limit,
    'plan',       v_plan,
    'week_start', v_week_start::TEXT,
    'notify_80',  v_cross_80,
    'notify_100', v_cross_100
  );
END;
$$;

REVOKE ALL ON FUNCTION public.increment_ai_quota(UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.increment_ai_quota(UUID) TO service_role;

-- 4. Função segura de leitura para o frontend (por semana)
CREATE OR REPLACE FUNCTION public.get_my_ai_quota()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id     UUID;
  v_plan       TEXT;
  v_limit      INTEGER;
  v_count      INTEGER;
  v_week_start DATE;
  v_week_end   DATE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Não autenticado';
  END IF;

  SELECT org_id INTO v_org_id FROM profiles WHERE id = auth.uid();
  IF v_org_id IS NULL THEN RAISE EXCEPTION 'Perfil não encontrado'; END IF;

  SELECT plan INTO v_plan FROM organizations WHERE id = v_org_id;
  v_limit      := ai_quota_limit_for_plan(COALESCE(v_plan, 'inicial'));
  v_week_start := date_trunc('week', CURRENT_DATE)::DATE;
  v_week_end   := v_week_start + 6;

  SELECT COALESCE(count, 0) INTO v_count
    FROM ai_weekly_quota
    WHERE org_id = v_org_id AND week_start = v_week_start;

  RETURN jsonb_build_object(
    'count',      COALESCE(v_count, 0),
    'limit',      v_limit,
    'plan',       COALESCE(v_plan, 'inicial'),
    'pct',        CASE WHEN v_limit > 0
                    THEN LEAST(ROUND((COALESCE(v_count, 0)::NUMERIC / v_limit) * 100), 100)
                    ELSE 0
                  END,
    'week_start', v_week_start::TEXT,
    'week_end',   v_week_end::TEXT,
    'resets_in',  (v_week_start + 7 - CURRENT_DATE)  -- dias até resetar
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_ai_quota() FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_my_ai_quota() TO authenticated;
