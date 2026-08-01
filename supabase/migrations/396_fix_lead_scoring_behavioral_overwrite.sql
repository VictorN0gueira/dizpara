-- Fase 13 da auditoria completa (2026-08-01), achados 13.4 e 13.5.
--
-- 13.4 (ALTO): "Tag de prioridade" em calculate_lead_score usa `v_priority_tags
-- && v_lead.tags` — overlap de array é case-sensitive. LeadScoringSection.tsx
-- força .toLowerCase() ao salvar priority_tags ("VIP" -> "vip"), mas
-- leads.tags preserva a caixa original digitada em qualquer outro lugar do
-- app. Org que usa a tag "VIP" nunca recebe o bônus de +20, apesar do
-- Settings mostrar a tag corretamente configurada.
--
-- 13.5 (ALTO): calculate_lead_score grava `lead_score = v_score` absoluto.
-- v_score é 100% recomputado a partir de atributos estáticos (rating,
-- keywords, tag de prioridade, penalidades) — não inclui os ganhos de
-- increment_lead_score (abriu e-mail, clicou, respondeu WhatsApp). Toda vez
-- que o usuário clica "Recalcular todos os scores" (ou o lead é editado e o
-- trigger recalcula), o engajamento comportamental acumulado é apagado e
-- substituído pelo score estático puro. Bônus: increment_lead_score recebe
-- p_factor mas nunca grava em score_factors — a origem comportamental do
-- score nunca aparece no histórico de fatores.
--
-- FIX: separa a base estática (recalculada por calculate_lead_score) do
-- delta comportamental (acumulado por increment_lead_score), somando os dois
-- pra formar lead_score. Assim recalcular a base nunca mais apaga o
-- engajamento real, e increment_lead_score passa a registrar o fator.

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS base_score int NOT NULL DEFAULT 50,
  ADD COLUMN IF NOT EXISTS behavioral_score_delta int NOT NULL DEFAULT 0;

-- Backfill: assume que o lead_score atual já é a base (não há como reconstruir
-- retroativamente quanto veio de comportamento vs. atributo estático) — a
-- próxima recalculação (manual ou via trigger) substitui base_score pelo
-- valor estático real; o delta comportamental futuro passa a acumular corretamente.
UPDATE public.leads SET base_score = COALESCE(lead_score, 50) WHERE base_score = 50;

CREATE OR REPLACE FUNCTION public.increment_lead_score(
  p_lead_id UUID,
  p_delta   INTEGER,
  p_factor  TEXT DEFAULT ''
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_base int;
  v_new_delta int;
BEGIN
  SELECT base_score, LEAST(50, GREATEST(-50, behavioral_score_delta + p_delta))
    INTO v_base, v_new_delta
  FROM public.leads
  WHERE id = p_lead_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.leads
  SET behavioral_score_delta = v_new_delta,
      lead_score = LEAST(100, GREATEST(0, v_base + v_new_delta)),
      score_factors = CASE
        WHEN nullif(trim(p_factor), '') IS NOT NULL
        THEN score_factors || jsonb_build_object('factor', p_factor, 'delta', p_delta, 'at', now())
        ELSE score_factors
      END
  WHERE id = p_lead_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.increment_lead_score(UUID, INTEGER, TEXT) TO service_role;

-- calculate_lead_score: mesma lógica estática de antes, exceto a tag de
-- prioridade (agora case-insensitive) e a gravação final, que soma o delta
-- comportamental em vez de sobrescrevê-lo.
CREATE OR REPLACE FUNCTION public.calculate_lead_score(p_lead_id uuid)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lead record;
  v_org_id uuid;
  v_keywords text[];
  v_priority_tags text[];
  v_sensitivity text;
  v_score int := 50;
  v_factors jsonb := '[]'::jsonb;
  v_keyword text;
  v_keyword_hits int := 0;
  v_sensitivity_mult numeric;
  v_final int;
BEGIN
  SELECT * INTO v_lead FROM public.leads WHERE id = p_lead_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lead não encontrado: %', p_lead_id;
  END IF;
  v_org_id := v_lead.org_id;

  SELECT category_keywords, priority_tags, sensitivity
    INTO v_keywords, v_priority_tags, v_sensitivity
  FROM public.lead_scoring_config
  WHERE org_id = v_org_id;
  IF NOT FOUND THEN
    v_keywords := '{}'::text[];
    v_priority_tags := '{vip}'::text[];
    v_sensitivity := 'equilibrado';
  END IF;

  -- ── Rating Google ────────────────────────────────────────────────
  IF v_lead.rating IS NOT NULL THEN
    IF v_lead.rating >= 4.5 THEN
      v_score := v_score + 15;
      v_factors := v_factors || jsonb_build_object('factor', 'rating_alto', 'delta', 15);
    ELSIF v_lead.rating < 3.0 THEN
      v_score := v_score - 15;
      v_factors := v_factors || jsonb_build_object('factor', 'rating_baixo', 'delta', -15);
    END IF;
  END IF;

  -- ── Palavras-chave de categoria ──────────────────────────────────
  IF v_keywords IS NOT NULL AND array_length(v_keywords, 1) > 0 AND v_lead.category IS NOT NULL THEN
    FOREACH v_keyword IN ARRAY v_keywords LOOP
      IF v_lead.category ILIKE '%' || v_keyword || '%' THEN
        v_keyword_hits := v_keyword_hits + 1;
      END IF;
    END LOOP;
    IF v_keyword_hits > 0 THEN
      v_score := v_score + LEAST(20, v_keyword_hits * 10);
      v_factors := v_factors || jsonb_build_object('factor', 'category_keyword', 'delta', LEAST(20, v_keyword_hits * 10));
    END IF;
  END IF;

  -- ── Tag de prioridade (fix 13.4: comparação case-insensitive) ────
  IF EXISTS (
    SELECT 1 FROM unnest(v_priority_tags) pt
    JOIN unnest(COALESCE(v_lead.tags, '{}'::text[])) lt ON lower(lt) = lower(pt)
  ) THEN
    v_score := v_score + 20;
    v_factors := v_factors || jsonb_build_object('factor', 'priority_tag', 'delta', 20);
  END IF;

  -- ── Penalidades ───────────────────────────────────────────────────
  IF v_lead.name IS NOT NULL AND
     v_lead.name ~* '^(estabelecimento|comércio|comercio|loja|empresa|servi[çc]os?)$' THEN
    v_score := v_score - 10;
    v_factors := v_factors || jsonb_build_object('factor', 'name_generic', 'delta', -10);
  END IF;
  IF (v_lead.email IS NULL OR v_lead.email = '') AND
     (v_lead.phone IS NULL OR v_lead.phone = '') THEN
    v_score := v_score - 15;
    v_factors := v_factors || jsonb_build_object('factor', 'no_contact', 'delta', -15);
  END IF;

  -- ── Sensibilidade: estica/comprime a distância do neutro (50) ────
  v_sensitivity_mult := CASE v_sensitivity
    WHEN 'conservador' THEN 0.7
    WHEN 'agressivo'   THEN 1.3
    ELSE 1.0
  END;
  v_score := 50 + round((v_score - 50) * v_sensitivity_mult);
  v_score := GREATEST(0, LEAST(100, v_score));

  -- Fix 13.5: soma o delta comportamental acumulado em vez de sobrescrevê-lo
  v_final := GREATEST(0, LEAST(100, v_score + v_lead.behavioral_score_delta));

  UPDATE public.leads
  SET base_score        = v_score,
      lead_score        = v_final,
      score_factors     = v_factors,
      score_updated_at  = now()
  WHERE id = p_lead_id;

  RETURN v_final;
END;
$$;

REVOKE ALL ON FUNCTION public.calculate_lead_score(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.calculate_lead_score(uuid) TO service_role;
