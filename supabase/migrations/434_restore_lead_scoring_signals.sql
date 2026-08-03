-- Fix (relatado pelo usuário, 2026-08-03): quase todo lead capturado
-- pontuava "Morno" (50-65), mesmo com e-mail, telefone, site e CNPJ.
--
-- ROOT CAUSE (investigação sistemática, confirmada linha a linha contra
-- dados reais de produção): a migration 396 (Fase 13 da auditoria,
-- 2026-08-01) reescreveu calculate_lead_score() do zero pra corrigir 2
-- bugs reais (tag de prioridade case-sensitive, e score comportamental
-- sendo apagado a cada recálculo) — mas, sem intenção, usou uma versão
-- SIMPLIFICADA da base estática que **removeu inteiramente** os blocos de
-- e-mail (+10), telefone (+5), site (+5/+10), foto (+3) e endereço
-- completo (+5) que a migration 030 original já tinha, e reduziu a nota
-- do Google de 4 faixas proporcionais (+15/+10/+3/-5) pra um único
-- limiar binário (+15/-15). O dicionário de rótulos do frontend
-- (src/lib/leadScoring.ts, FACTOR_LABELS) nunca foi atualizado — ainda
-- tem entradas pra has_email/has_phone/website_br/has_photo/
-- address_complete, confirmando que a remoção foi acidental, não uma
-- decisão de produto.
--
-- Resultado prático: pra uma org sem lead_scoring_config customizado
-- (o caso comum — keywords/tags exigem configuração manual em Settings),
-- a ÚNICA variável que ainda mexia no score era o limiar de nota >=4.5,
-- fazendo quase todo lead cair no mesmo score (50 ou 65) independente de
-- ter e-mail+telefone+site+CNPJ ou nenhum contato (além do mínimo pra
-- não levar a penalidade de -15).
--
-- FIX: restaura os sinais da 030 (com o match de categoria também
-- olhando o nome, não só a categoria — outra simplificação silenciosa da
-- 396), mantém os 2 fixes reais da 396 (tag case-insensitive, separação
-- base_score/behavioral_score_delta), e adiciona um sinal novo pro CNPJ
-- (o usuário notou especificamente que CNPJ verificado não influenciava
-- nada — é um sinal real de legitimidade que nenhuma versão anterior
-- pontuava).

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

  -- ── Rating Google (4 faixas proporcionais — restaurado da migration
  -- 030; a 396 tinha simplificado pra um único limiar binário >=4.5) ────
  IF v_lead.rating IS NOT NULL THEN
    IF v_lead.rating >= 4.5 THEN
      v_score := v_score + 15;
      v_factors := v_factors || jsonb_build_object('factor', 'rating_excellent', 'delta', 15);
    ELSIF v_lead.rating >= 4.0 THEN
      v_score := v_score + 10;
      v_factors := v_factors || jsonb_build_object('factor', 'rating_good', 'delta', 10);
    ELSIF v_lead.rating >= 3.0 THEN
      v_score := v_score + 3;
      v_factors := v_factors || jsonb_build_object('factor', 'rating_average', 'delta', 3);
    ELSE
      v_score := v_score - 5;
      v_factors := v_factors || jsonb_build_object('factor', 'rating_low', 'delta', -5);
    END IF;
  END IF;

  -- ── E-mail (restaurado — removido sem intenção pela 396) ─────────────
  IF v_lead.email IS NOT NULL AND v_lead.email <> '' THEN
    v_score := v_score + 10;
    v_factors := v_factors || jsonb_build_object('factor', 'has_email', 'delta', 10);
    IF v_lead.email_source = 'manual' THEN
      v_score := v_score + 5;
      v_factors := v_factors || jsonb_build_object('factor', 'email_manual', 'delta', 5);
    ELSIF v_lead.email_source = 'rdap' THEN
      v_score := v_score + 2;
      v_factors := v_factors || jsonb_build_object('factor', 'email_rdap', 'delta', 2);
    END IF;
  END IF;

  -- ── Telefone (restaurado) ─────────────────────────────────────────
  IF v_lead.phone IS NOT NULL AND v_lead.phone <> '' THEN
    v_score := v_score + 5;
    v_factors := v_factors || jsonb_build_object('factor', 'has_phone', 'delta', 5);
  END IF;

  -- ── Site (restaurado) ─────────────────────────────────────────────
  IF v_lead.website IS NOT NULL AND v_lead.website <> '' THEN
    IF v_lead.website ~* '\.(com|org|net)\.br' THEN
      v_score := v_score + 10;
      v_factors := v_factors || jsonb_build_object('factor', 'website_br', 'delta', 10);
    ELSE
      v_score := v_score + 5;
      v_factors := v_factors || jsonb_build_object('factor', 'website_other', 'delta', 5);
    END IF;
  END IF;

  -- ── Foto (restaurado) ─────────────────────────────────────────────
  IF v_lead.photo_url IS NOT NULL AND v_lead.photo_url <> '' THEN
    v_score := v_score + 3;
    v_factors := v_factors || jsonb_build_object('factor', 'has_photo', 'delta', 3);
  END IF;

  -- ── Endereço completo (restaurado) ────────────────────────────────
  IF v_lead.address IS NOT NULL AND v_lead.address <> '' AND
     v_lead.city IS NOT NULL AND v_lead.city <> '' AND
     v_lead.state IS NOT NULL AND v_lead.state <> '' THEN
    v_score := v_score + 5;
    v_factors := v_factors || jsonb_build_object('factor', 'address_complete', 'delta', 5);
  END IF;

  -- ── CNPJ verificado (NOVO — sinal real de legitimidade que nenhuma
  -- versão anterior pontuava; o usuário notou especificamente que CNPJ
  -- não influenciava o score em nada) ──────────────────────────────────
  IF v_lead.cnpj IS NOT NULL AND v_lead.cnpj <> '' THEN
    v_score := v_score + 8;
    v_factors := v_factors || jsonb_build_object('factor', 'has_cnpj', 'delta', 8);
  END IF;

  -- ── Palavras-chave de categoria (restaura o match em categoria+nome
  -- da migration 030 — a 396 tinha reduzido pra só categoria) ──────────
  IF v_keywords IS NOT NULL AND array_length(v_keywords, 1) > 0 THEN
    FOREACH v_keyword IN ARRAY v_keywords LOOP
      IF v_keyword <> '' AND
         lower(COALESCE(v_lead.category, '') || ' ' || COALESCE(v_lead.name, ''))
         LIKE '%' || lower(v_keyword) || '%' THEN
        v_keyword_hits := v_keyword_hits + 1;
      END IF;
    END LOOP;
    IF v_keyword_hits > 0 THEN
      v_score := v_score + LEAST(20, v_keyword_hits * 10);
      v_factors := v_factors || jsonb_build_object(
        'factor', 'category_match', 'delta', LEAST(20, v_keyword_hits * 10), 'count', v_keyword_hits
      );
    END IF;
  END IF;

  -- ── Tag de prioridade (mantém o fix 13.4 da 396: case-insensitive) ───
  IF EXISTS (
    SELECT 1 FROM unnest(v_priority_tags) pt
    JOIN unnest(COALESCE(v_lead.tags, '{}'::text[])) lt ON lower(lt) = lower(pt)
  ) THEN
    v_score := v_score + 20;
    v_factors := v_factors || jsonb_build_object('factor', 'priority_tag', 'delta', 20);
  END IF;

  -- ── Penalidades (inalteradas) ─────────────────────────────────────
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

  -- ── Sensibilidade (inalterado) ────────────────────────────────────
  v_sensitivity_mult := CASE v_sensitivity
    WHEN 'conservador' THEN 0.7
    WHEN 'agressivo'   THEN 1.3
    ELSE 1.0
  END;
  v_score := 50 + round((v_score - 50) * v_sensitivity_mult);
  v_score := GREATEST(0, LEAST(100, v_score));

  -- Mantém o fix 13.5 da 396: soma o delta comportamental acumulado em
  -- vez de sobrescrever (engajamento real nunca é apagado por recálculo).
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

-- Backfill: recalcula TODOS os leads existentes (todas as orgs) com a
-- fórmula corrigida — sem isso, só leads novos se beneficiariam do fix.
DO $$
DECLARE
  v_lead_id uuid;
BEGIN
  FOR v_lead_id IN SELECT id FROM public.leads LOOP
    PERFORM public.calculate_lead_score(v_lead_id);
  END LOOP;
END $$;
