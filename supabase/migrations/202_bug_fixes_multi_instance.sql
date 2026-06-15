BEGIN;

-- Migration 202: Correções de bugs pós-auditoria (2026-06-15)
--
-- BUG-302: assign_recipients_to_instances alocava leads para chips inativos
--          (paused_limit, paused_error) — leads presos em 'pendente' indefinidamente
-- BUG-310: claim_campaign_recipients cleanup não filtrava p_instance_id
--          — risco de double-claim entre instâncias concorrentes
-- BUG-311: RLS WITH CHECK não validava step_id ownership — cross-org injection

-- ─── BUG-302: Corrigir assign_recipients_to_instances ────────────────────────
-- Filtro estava AND status != 'paused_user', incluindo paused_limit e paused_error.
-- Corrigido para AND status = 'active' (consistente com redistribute_instance_recipients).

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

  SELECT COALESCE(SUM(FLOOR(v_total * split_pct::numeric / 100.0)::bigint), 0)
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
        FLOOR(v_total * split_pct::numeric / 100.0)::bigint AS floor_alloc,
        (v_total * split_pct::numeric / 100.0)
          - FLOOR(v_total * split_pct::numeric / 100.0) AS frac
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

    UPDATE campaign_recipients
    SET whatsapp_instance_id = v_config.instance_id
    WHERE id IN (
      SELECT id
      FROM campaign_recipients
      WHERE campaign_id = p_campaign_id
        AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
        AND status = 'pendente'
        AND whatsapp_instance_id IS NULL
      ORDER BY id
      LIMIT v_alloc
      FOR UPDATE SKIP LOCKED
    );
  END LOOP;
END;
$$;

-- ─── BUG-310: Corrigir claim_campaign_recipients — filtro de p_instance_id no cleanup ──
-- O UPDATE de orphans (processando → pendente) não filtrava por whatsapp_instance_id,
-- permitindo que Instância A resetasse recipients em processamento da Instância B.

CREATE OR REPLACE FUNCTION public.claim_campaign_recipients(
  p_campaign_id uuid,
  p_batch_size  int,
  p_step_id     uuid DEFAULT NULL,
  p_instance_id uuid DEFAULT NULL
)
RETURNS TABLE(id uuid, lead_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.my_org_id() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM campaigns WHERE id = p_campaign_id AND org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Campanha não encontrada ou sem permissão';
  END IF;

  UPDATE public.campaign_recipients
  SET status = 'pendente', claimed_at = NULL
  WHERE campaign_id = p_campaign_id
    AND status = 'processando'
    AND (p_step_id IS NULL OR step_id = p_step_id)
    AND (p_instance_id IS NULL OR whatsapp_instance_id = p_instance_id)
    AND claimed_at < NOW() - INTERVAL '10 minutes';

  RETURN QUERY
  WITH to_claim AS (
    SELECT cr.id
    FROM public.campaign_recipients cr
    WHERE cr.campaign_id = p_campaign_id
      AND cr.status = 'pendente'
      AND (p_step_id IS NULL OR cr.step_id = p_step_id)
      AND (p_instance_id IS NULL OR cr.whatsapp_instance_id = p_instance_id)
    ORDER BY cr.id
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.campaign_recipients cr
  SET status     = 'processando',
      claimed_at = NOW()
  FROM to_claim
  WHERE cr.id = to_claim.id
  RETURNING cr.id, cr.lead_id;
END;
$$;

-- ─── BUG-311: Atualizar RLS WITH CHECK para validar step_id ownership ────────
-- A política anterior validava campaign_id e instance_id mas não step_id.
-- Um atacante podia inserir step_id de outra org desde que campaign_id e instance_id fossem seus.

DROP POLICY IF EXISTS "org members can manage instance configs" ON public.campaign_instance_configs;

CREATE POLICY "org members can manage instance configs"
  ON public.campaign_instance_configs
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.campaigns c
      WHERE c.id = campaign_instance_configs.campaign_id
        AND c.org_id = public.my_org_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.campaigns c
      WHERE c.id = campaign_instance_configs.campaign_id
        AND c.org_id = public.my_org_id()
    )
    AND EXISTS (
      SELECT 1 FROM public.whatsapp_instances wi
      WHERE wi.id = campaign_instance_configs.instance_id
        AND wi.org_id = public.my_org_id()
    )
    AND (
      campaign_instance_configs.step_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.campaign_steps cs
        WHERE cs.id = campaign_instance_configs.step_id
          AND cs.campaign_id = campaign_instance_configs.campaign_id
      )
    )
  );

COMMIT;
