-- ─────────────────────────────────────────────────────────────────────────────
-- 097: Quota de IA por plano — segura, transparente e com notificações
-- ─────────────────────────────────────────────────────────────────────────────
-- SEGURANÇA: o limite NUNCA é aceito como parâmetro externo.
-- A função lê o plano da org diretamente no banco (SECURITY DEFINER),
-- impossibilitando bypass via HTTP, SQL injection ou manipulação de payload.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Flags de notificação na tabela de quota
ALTER TABLE public.ai_daily_quota
  ADD COLUMN IF NOT EXISTS notified_80  BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS notified_100 BOOLEAN NOT NULL DEFAULT false;

-- 2. Função auxiliar imutável: retorna o limite diário por plano
--    IMUTABLE = pode ser cacheada pelo planner, sem acesso ao banco
CREATE OR REPLACE FUNCTION public.ai_quota_limit_for_plan(p_plan TEXT)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_plan
    WHEN 'business' THEN 1500
    WHEN 'pro'      THEN  300
    ELSE                    0   -- inicial: sem qualificação de IA
  END;
$$;

-- 3. Função principal: incrementa quota e retorna estado completo
--    SECURITY DEFINER garante que:
--      a) RLS não interfere (roda como owner)
--      b) O plano é lido do banco — jamais aceito do chamador
--      c) Um atacante não pode passar p_limit=999999 para burlar o teto
CREATE OR REPLACE FUNCTION public.increment_ai_quota(p_org_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan          TEXT;
  v_limit         INTEGER;
  v_count         INTEGER;
  v_was_80        BOOLEAN;
  v_was_100       BOOLEAN;
  v_cross_80      BOOLEAN := false;
  v_cross_100     BOOLEAN := false;
BEGIN
  -- Lê plano diretamente no banco — NUNCA confia em parâmetro externo
  SELECT plan INTO v_plan FROM organizations WHERE id = p_org_id;
  IF v_plan IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'org_not_found', 'count', 0, 'limit', 0);
  END IF;

  v_limit := ai_quota_limit_for_plan(v_plan);

  -- Plano sem IA: retorna imediatamente sem incrementar
  IF v_limit = 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'plan_not_allowed', 'count', 0, 'limit', 0, 'plan', v_plan);
  END IF;

  -- Upsert atômico: insere ou incrementa o contador do dia
  INSERT INTO ai_daily_quota (org_id, date, count, notified_80, notified_100)
    VALUES (p_org_id, CURRENT_DATE, 1, false, false)
    ON CONFLICT (org_id, date) DO UPDATE
      SET count = ai_daily_quota.count + 1
    RETURNING count, notified_80, notified_100
      INTO v_count, v_was_80, v_was_100;

  -- Detecta cruzamento do limiar de 80% (dispara apenas uma vez)
  IF v_count >= FLOOR(v_limit * 0.8)::INTEGER AND NOT v_was_80 THEN
    UPDATE ai_daily_quota SET notified_80 = true
      WHERE org_id = p_org_id AND date = CURRENT_DATE;
    v_cross_80 := true;
  END IF;

  -- Detecta cruzamento de 100% (dispara apenas uma vez)
  IF v_count > v_limit AND NOT v_was_100 THEN
    UPDATE ai_daily_quota SET notified_100 = true
      WHERE org_id = p_org_id AND date = CURRENT_DATE;
    v_cross_100 := true;
  END IF;

  RETURN jsonb_build_object(
    'ok',           v_count <= v_limit,
    'count',        v_count,
    'limit',        v_limit,
    'plan',         v_plan,
    'notify_80',    v_cross_80,
    'notify_100',   v_cross_100
  );
END;
$$;

-- Apenas service_role pode incrementar — clientes jamais chegam aqui
REVOKE ALL ON FUNCTION public.increment_ai_quota(UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.increment_ai_quota(UUID) TO service_role;

-- Remover assinatura legada que aceitava p_limit externo (era insegura)
DROP FUNCTION IF EXISTS public.increment_ai_quota(UUID, INTEGER);

-- 4. Função segura de leitura para o frontend
--    SECURITY DEFINER lê apenas a org do usuário autenticado via profiles
CREATE OR REPLACE FUNCTION public.get_my_ai_quota()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id UUID;
  v_plan   TEXT;
  v_limit  INTEGER;
  v_count  INTEGER;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Não autenticado';
  END IF;

  SELECT org_id INTO v_org_id FROM profiles WHERE id = auth.uid();
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Perfil não encontrado';
  END IF;

  SELECT plan INTO v_plan FROM organizations WHERE id = v_org_id;
  v_limit := ai_quota_limit_for_plan(COALESCE(v_plan, 'inicial'));

  SELECT COALESCE(count, 0) INTO v_count
    FROM ai_daily_quota
    WHERE org_id = v_org_id AND date = CURRENT_DATE;

  RETURN jsonb_build_object(
    'count',  COALESCE(v_count, 0),
    'limit',  v_limit,
    'plan',   COALESCE(v_plan, 'inicial'),
    'pct',    CASE WHEN v_limit > 0
                THEN LEAST(ROUND((COALESCE(v_count, 0)::NUMERIC / v_limit) * 100), 100)
                ELSE 0
              END
  );
END;
$$;

-- Qualquer usuário autenticado pode ler a própria quota — sem RLS bypass
REVOKE ALL ON FUNCTION public.get_my_ai_quota() FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_my_ai_quota() TO authenticated;
