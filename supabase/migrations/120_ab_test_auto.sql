-- Novas colunas para configuração do A/B test automático
ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS ab_test_sample_pct   integer NOT NULL DEFAULT 20
                                                CHECK (ab_test_sample_pct BETWEEN 10 AND 50),
  ADD COLUMN IF NOT EXISTS ab_test_eval_hours   integer NOT NULL DEFAULT 24
                                                CHECK (ab_test_eval_hours BETWEEN 1 AND 168),
  ADD COLUMN IF NOT EXISTS ab_winner_selected_at timestamptz;

COMMENT ON COLUMN campaigns.ab_test_sample_pct   IS 'Porcentagem do público usado para testar variantes (10-50%)';
COMMENT ON COLUMN campaigns.ab_test_eval_hours   IS 'Horas após conclusão da amostra para selecionar vencedor (1-168h)';
COMMENT ON COLUMN campaigns.ab_winner_selected_at IS 'Quando o vencedor foi selecionado automaticamente';

-- RPC para selecionar o vencedor do A/B test
CREATE OR REPLACE FUNCTION evaluate_ab_winner(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_campaign campaigns%ROWTYPE;
  v_variant_count integer;
  v_best_variant integer := 0;
  v_best_rate float := -1;
  v_variant_stats jsonb := '[]'::jsonb;
  v_row record;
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
      COUNT(*) FILTER (WHERE status IN ('abriu', 'clicou')) AS engaged
    FROM campaign_recipients
    WHERE campaign_id = p_campaign_id
      AND variant_index IS NOT NULL
      AND status NOT IN ('pendente', 'processando', 'falhou')
    GROUP BY variant_index
    ORDER BY variant_index
  LOOP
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

-- Cron para avaliar vencedores pendentes a cada hora
DO $cron_ab$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'evaluate-ab-winners') THEN
    PERFORM cron.unschedule('evaluate-ab-winners');
  END IF;
  PERFORM cron.schedule(
    'evaluate-ab-winners',
    '0 * * * *',
    $cmd$
      SELECT evaluate_ab_winner(id)
      FROM campaigns
      WHERE
        body_variants IS NOT NULL
        AND jsonb_array_length(body_variants) >= 2
        AND ab_winner_selected_at IS NULL
        AND ab_winner_variant IS NULL
        AND started_at IS NOT NULL
        AND started_at + (ab_test_eval_hours || ' hours')::interval <= now()
        AND status IN ('enviando', 'pausada', 'concluida');
    $cmd$
  );
END $cron_ab$;

-- Revoke execute permission from public roles to prevent unauthorized RPC calls
-- pg_cron (superuser) still executes via direct SQL, unaffected by this
REVOKE EXECUTE ON FUNCTION evaluate_ab_winner(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION evaluate_ab_winner(uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION evaluate_ab_winner(uuid) FROM authenticated;
