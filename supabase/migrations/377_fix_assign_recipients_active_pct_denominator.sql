-- ─────────────────────────────────────────────────────────────────────────────
-- 377: assign_recipients_to_instances normaliza pela soma ATIVA de split_pct
--
-- PROBLEMA (Ultimate Code Review, achado 7.2 — ALTO):
--   assign_recipients_to_instances (migration 205) divide sempre por um
--   denominador fixo de 100.0, assumindo que os chips 'active' somam 100% dos
--   splits configurados. Mas validate_instance_configs_sum só garante essa
--   soma = 100 no MOMENTO em que os splits são salvos — quando um chip sai de
--   'active' (freio de saúde, limite diário, erro), os splits ATIVOS restantes
--   somam MENOS que 100, e a função continua dividindo por 100.0 fixo.
--
--   Resultado: sub-alocação. Ex.: splits 40/30/30, o chip de 30% pausa — só
--   restam 2 configs ativos (40+30=70). v_sum_floor = floor(total*40/100) +
--   floor(total*30/100) = 70% do total, e o loop de "extra" (v_extra =
--   total - v_sum_floor) só distribui +1 por config ativo, nunca fecha a
--   conta pra totais grandes — os recipients restantes ficam com
--   whatsapp_instance_id NULL PARA SEMPRE (claim_campaign_recipients exige um
--   p_instance_id vindo dessa coluna; nunca são reclamados por ninguém).
--
--   O sócio redistribute_instance_recipients (mesma migration 205) já faz
--   certo: normaliza pela SOMA REAL dos split_pct ativos (v_total_pct), não
--   por um fixo. Este fix aplica o mesmo padrão aqui.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.assign_recipients_to_instances(
  p_campaign_id uuid,
  p_step_id     uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total     bigint;
  v_total_pct integer;
  v_sum_floor bigint;
  v_extra     bigint;
  v_config    RECORD;
  v_alloc     bigint;
BEGIN
  IF public.my_org_id() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM campaigns WHERE id = p_campaign_id AND org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Campanha não encontrada ou sem permissão';
  END IF;

  SELECT COUNT(*) INTO v_total
  FROM campaign_recipients
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
    AND status = 'pendente'
    AND whatsapp_instance_id IS NULL;

  IF v_total = 0 THEN RETURN; END IF;

  -- Fix 7.2: soma REAL dos splits ativos (pode ser < 100 se algum chip pausou).
  SELECT COALESCE(SUM(split_pct), 0) INTO v_total_pct
  FROM campaign_instance_configs
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
    AND status = 'active';

  -- Nenhum chip ativo pra receber — não há como assignar agora (mesmo
  -- comportamento de "sem trabalho a fazer" de redistribute_instance_recipients).
  IF v_total_pct = 0 THEN RETURN; END IF;

  SELECT COALESCE(SUM(FLOOR(v_total * split_pct::numeric / v_total_pct::numeric)::bigint), 0)
  INTO v_sum_floor
  FROM campaign_instance_configs
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
    AND status = 'active';

  v_extra := GREATEST(0, v_total - v_sum_floor);

  FOR v_config IN
    WITH alloc_calc AS (
      SELECT
        instance_id,
        sort_order,
        FLOOR(v_total * split_pct::numeric / v_total_pct::numeric)::bigint AS floor_alloc,
        (v_total * split_pct::numeric / v_total_pct::numeric)
          - FLOOR(v_total * split_pct::numeric / v_total_pct::numeric) AS frac
      FROM campaign_instance_configs
      WHERE campaign_id = p_campaign_id
        AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
        AND status = 'active'
    )
    SELECT
      instance_id,
      sort_order,
      floor_alloc,
      frac,
      ROW_NUMBER() OVER (ORDER BY frac DESC, sort_order) AS rn
    FROM alloc_calc
    ORDER BY sort_order
  LOOP
    v_alloc := v_config.floor_alloc + CASE WHEN v_config.rn <= v_extra THEN 1 ELSE 0 END;

    IF v_alloc = 0 THEN CONTINUE; END IF;

    WITH locked AS (
      SELECT id
      FROM campaign_recipients
      WHERE campaign_id = p_campaign_id
        AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
        AND status = 'pendente'
        AND whatsapp_instance_id IS NULL
      ORDER BY id
      LIMIT v_alloc
      FOR UPDATE SKIP LOCKED
    )
    UPDATE campaign_recipients cr
    SET whatsapp_instance_id = v_config.instance_id
    FROM locked
    WHERE cr.id = locked.id;
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.assign_recipients_to_instances(uuid, uuid) FROM anon, authenticated, public;
GRANT  EXECUTE ON FUNCTION public.assign_recipients_to_instances(uuid, uuid) TO service_role;
