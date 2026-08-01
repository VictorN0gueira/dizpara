-- ─────────────────────────────────────────────────────────────────────────────
-- 392: evaluate_ab_winner quebrado em 5 frentes (achado 11.4 — ALTO)
--
-- 1) v_best_rate=-1 + comparação com `>` estrito: em empate (comum quando
--    ainda não há dados — todas as variantes em 0.0), a variante 0 sempre
--    vence. Isso por si só é um tie-break razoável (determinístico, sem
--    viés de ordem além do índice) — o problema real é que ele dispara
--    ANTES de haver dado suficiente pra decidir qualquer coisa (achado #3).
-- 2) `engaged` conta só status='abriu'/'clicou' — exclusivos de e-mail.
--    Campanha de WhatsApp nunca grava esses status (usa delivered_at/
--    read_at, migration 347) → engaged sempre 0 → toda campanha de
--    WhatsApp elege a variante 0 deterministicamente, nunca a real vencedora.
-- 3) Sem amostra mínima: 1 envio com 1 engajamento (100%) vence 500 envios
--    com 400 (80%) — estatisticamente não confiável.
-- 4) Se o FOR não retorna nenhuma linha (nenhum recipient amostrado saiu de
--    pendente/processando/falhou ainda), v_best_variant fica no default (0)
--    e a função grava esse "vencedor" mesmo assim, irreversivelmente
--    (ab_winner_selected_at trava contra reavaliação).
-- 5) O cron dispara em `started_at + ab_test_eval_hours`, mas o COMMENT da
--    coluna promete "horas após CONCLUSÃO DA AMOSTRA" — campanhas grandes
--    onde a amostra ainda está sendo despachada (rate limit/aquecimento)
--    são avaliadas com dado parcial.
--
-- FIX:
-- 1+3) Exige amostra mínima de 30 envios POR VARIANTE antes de decidir —
--      sem isso, retorna 'insufficient_sample' sem gravar vencedor (cron
--      tenta de novo na próxima hora).
-- 2)   engaged usa 'abriu'/'clicou' pra e-mail e `read_at IS NOT NULL`
--      (leu a mensagem) pra WhatsApp.
-- 4)   só grava ab_winner_variant/ab_winner_selected_at quando o loop
--      encontrou pelo menos 1 variante com dado E a amostra mínima foi
--      atingida — nunca mais um "vencedor" fantasma da variante 0.
-- 5)   cron ganha a condição extra de que nenhum recipient amostrado
--      (variant_index IS NOT NULL) ainda está pendente/processando — ou
--      seja, a amostra já terminou de ser despachada, além do prazo
--      mínimo de started_at + ab_test_eval_hours já existente.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION evaluate_ab_winner(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_campaign campaigns%ROWTYPE;
  v_variant_count integer;
  v_best_variant integer;
  v_best_rate float := -1;
  v_variant_stats jsonb := '[]'::jsonb;
  v_row record;
  v_found_any boolean := false;
  v_min_sample_met boolean := true;
  MIN_SAMPLE_PER_VARIANT CONSTANT integer := 30;
BEGIN
  SELECT * INTO v_campaign FROM campaigns WHERE id = p_campaign_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Campaign not found');
  END IF;

  IF v_campaign.body_variants IS NULL OR jsonb_array_length(v_campaign.body_variants) < 2 THEN
    RETURN jsonb_build_object('error', 'No variants to evaluate');
  END IF;

  IF v_campaign.ab_winner_selected_at IS NOT NULL THEN
    RETURN jsonb_build_object('already_evaluated', true, 'winner', v_campaign.ab_winner_variant);
  END IF;

  v_variant_count := jsonb_array_length(v_campaign.body_variants);

  FOR v_row IN
    SELECT
      variant_index,
      COUNT(*) FILTER (WHERE status IN ('enviado', 'abriu', 'clicou')) AS sent,
      COUNT(*) FILTER (
        WHERE (v_campaign.channel = 'email' AND status IN ('abriu', 'clicou'))
           OR (v_campaign.channel <> 'email' AND read_at IS NOT NULL)
      ) AS engaged
    FROM campaign_recipients
    WHERE campaign_id = p_campaign_id
      AND variant_index IS NOT NULL
      AND status NOT IN ('pendente', 'processando', 'falhou')
    GROUP BY variant_index
    ORDER BY variant_index
  LOOP
    v_found_any := true;
    IF v_row.sent < MIN_SAMPLE_PER_VARIANT THEN
      v_min_sample_met := false;
    END IF;

    DECLARE
      v_rate float := CASE WHEN v_row.sent > 0 THEN v_row.engaged::float / v_row.sent ELSE 0 END;
    BEGIN
      v_variant_stats := v_variant_stats || jsonb_build_object(
        'variant', v_row.variant_index,
        'sent', v_row.sent,
        'engaged', v_row.engaged,
        'rate', round(v_rate::numeric, 4)
      );

      IF v_rate > v_best_rate THEN
        v_best_rate := v_rate;
        v_best_variant := v_row.variant_index;
      END IF;
    END;
  END LOOP;

  -- Achados #3/#4: sem dado nenhum, ou sem amostra mínima em TODAS as
  -- variantes que já enviaram, não decide nada — deixa pro cron tentar de
  -- novo na próxima hora, em vez de gravar um vencedor sem base real.
  IF NOT v_found_any OR NOT v_min_sample_met THEN
    RETURN jsonb_build_object(
      'insufficient_sample', true,
      'min_sample_per_variant', MIN_SAMPLE_PER_VARIANT,
      'stats', v_variant_stats
    );
  END IF;

  UPDATE campaigns
  SET
    ab_winner_variant       = v_best_variant,
    ab_winner_selected_at   = now()
  WHERE id = p_campaign_id;

  RETURN jsonb_build_object(
    'winner', v_best_variant,
    'rate', v_best_rate,
    'stats', v_variant_stats
  );
END;
$$;

-- Achado #5: além do prazo de started_at + ab_test_eval_hours (mantido como
-- piso mínimo), exige que a amostra (recipients com variant_index) já tenha
-- terminado de ser despachada — nenhum ainda pendente/processando.
DO $cron_ab_fix$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'evaluate-ab-winners') THEN
    PERFORM cron.unschedule('evaluate-ab-winners');
  END IF;
  PERFORM cron.schedule(
    'evaluate-ab-winners',
    '0 * * * *',
    $cmd$
      SELECT evaluate_ab_winner(c.id)
      FROM campaigns c
      WHERE
        c.body_variants IS NOT NULL
        AND jsonb_array_length(c.body_variants) >= 2
        AND c.ab_winner_selected_at IS NULL
        AND c.ab_winner_variant IS NULL
        AND c.started_at IS NOT NULL
        AND c.started_at + (c.ab_test_eval_hours || ' hours')::interval <= now()
        AND c.status IN ('enviando', 'pausada', 'concluida')
        AND NOT EXISTS (
          SELECT 1 FROM campaign_recipients cr
          WHERE cr.campaign_id = c.id
            AND cr.variant_index IS NOT NULL
            AND cr.status IN ('pendente', 'processando')
        );
    $cmd$
  );
END $cron_ab_fix$;
