-- Migration 199: Multi-Connection Campaign Split
-- Permite distribuir leads entre múltiplas instâncias WhatsApp por campanha/step.
-- Compatibilidade retroativa: coluna whatsapp_instance_id em campaign_recipients é nullable.
-- Campanhas existentes (sem rows em campaign_instance_configs) continuam no modo legado.

-- ─── 1. Coluna em campaign_recipients ────────────────────────────────────────

ALTER TABLE public.campaign_recipients
  ADD COLUMN IF NOT EXISTS whatsapp_instance_id uuid
    REFERENCES public.whatsapp_instances(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_cr_instance_pending
  ON public.campaign_recipients(campaign_id, whatsapp_instance_id, status)
  WHERE status = 'pendente';

-- Índice para o padrão de acesso do assign loop: busca recipients sem instância atribuída
CREATE INDEX IF NOT EXISTS idx_cr_unassigned_pending
  ON public.campaign_recipients(campaign_id, id)
  WHERE status = 'pendente' AND whatsapp_instance_id IS NULL;

-- ─── 2. Tabela campaign_instance_configs ─────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.campaign_instance_configs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id      uuid NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  step_id          uuid REFERENCES public.campaign_steps(id) ON DELETE CASCADE,
  instance_id      uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE RESTRICT,
  split_pct        integer NOT NULL CHECK (split_pct > 0 AND split_pct <= 100),
  sort_order       integer NOT NULL DEFAULT 0,
  on_limit_action  text NOT NULL DEFAULT 'wait'
                     CHECK (on_limit_action IN ('wait', 'redistribute')),
  next_batch_at    timestamptz,
  status           text NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'paused_limit', 'paused_user')),
  created_at       timestamptz DEFAULT now()
);

-- UNIQUE usando COALESCE para tratar NULL corretamente (PG trata NULL != NULL em UNIQUE).
-- step_id NULL = campanha simples; step_id NOT NULL = step de sequência.
CREATE UNIQUE INDEX IF NOT EXISTS campaign_instance_configs_unique
  ON public.campaign_instance_configs(
    campaign_id,
    COALESCE(step_id, '00000000-0000-0000-0000-000000000000'::uuid),
    instance_id
  );

CREATE INDEX IF NOT EXISTS idx_cic_campaign_step
  ON public.campaign_instance_configs(campaign_id, step_id);

-- ─── 3. RLS ──────────────────────────────────────────────────────────────────

ALTER TABLE public.campaign_instance_configs ENABLE ROW LEVEL SECURITY;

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
  );

-- ─── 4. RPC: assign_recipients_to_instances ──────────────────────────────────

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
  -- Guard: verificar que a campanha pertence à org do caller (ou é chamada via service_role)
  -- my_org_id() retorna NULL para service_role — neste caso, pular o check.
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
    AND status != 'paused_user';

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
        AND status != 'paused_user'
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

-- ─── 5. RPC: claim_campaign_recipients (extensão backward-compatible) ─────────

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
  UPDATE public.campaign_recipients
  SET status = 'pendente', claimed_at = NULL
  WHERE campaign_id = p_campaign_id
    AND status = 'processando'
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

-- ─── 6. RPC: redistribute_instance_recipients ────────────────────────────────

CREATE OR REPLACE FUNCTION public.redistribute_instance_recipients(
  p_campaign_id      uuid,
  p_from_instance_id uuid,
  p_step_id          uuid DEFAULT NULL
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total_pending  bigint;
  v_total_pct      integer;
  v_sum_floor      bigint;
  v_extra          bigint;
  v_config         RECORD;
  v_alloc          bigint;
  v_moved          int := 0;
  v_batch_moved    int;
BEGIN
  -- Guard: verificar que a campanha pertence à org do caller (ou é chamada via service_role)
  -- my_org_id() retorna NULL para service_role — neste caso, pular o check.
  IF public.my_org_id() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM campaigns WHERE id = p_campaign_id AND org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Campanha não encontrada ou sem permissão';
  END IF;

  SELECT COUNT(*) INTO v_total_pending
  FROM campaign_recipients
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
    AND status = 'pendente'
    AND whatsapp_instance_id = p_from_instance_id;

  IF v_total_pending = 0 THEN RETURN 0; END IF;

  SELECT COALESCE(SUM(split_pct), 0) INTO v_total_pct
  FROM campaign_instance_configs
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
    AND instance_id != p_from_instance_id
    AND status = 'active';

  IF v_total_pct = 0 THEN RETURN 0; END IF;

  SELECT COALESCE(SUM(
    FLOOR(v_total_pending * split_pct::numeric / v_total_pct::numeric)::bigint
  ), 0) INTO v_sum_floor
  FROM campaign_instance_configs
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
    AND instance_id != p_from_instance_id
    AND status = 'active';

  v_extra := GREATEST(0, v_total_pending - v_sum_floor);

  FOR v_config IN
    WITH alloc_calc AS (
      SELECT
        instance_id,
        sort_order,
        FLOOR(v_total_pending * split_pct::numeric / v_total_pct::numeric)::bigint AS floor_alloc,
        (v_total_pending * split_pct::numeric / v_total_pct::numeric)
          - FLOOR(v_total_pending * split_pct::numeric / v_total_pct::numeric) AS frac
      FROM campaign_instance_configs
      WHERE campaign_id = p_campaign_id
        AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
        AND instance_id != p_from_instance_id
        AND status = 'active'
    )
    SELECT
      instance_id,
      floor_alloc,
      frac,
      sort_order,
      ROW_NUMBER() OVER (ORDER BY frac DESC, sort_order) AS rn
    FROM alloc_calc
    ORDER BY sort_order
  LOOP
    v_alloc := v_config.floor_alloc + CASE WHEN v_config.rn <= v_extra THEN 1 ELSE 0 END;
    IF v_alloc = 0 THEN CONTINUE; END IF;

    WITH moved AS (
      UPDATE campaign_recipients
      SET whatsapp_instance_id = v_config.instance_id
      WHERE id IN (
        SELECT id
        FROM campaign_recipients
        WHERE campaign_id = p_campaign_id
          AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
          AND status = 'pendente'
          AND whatsapp_instance_id = p_from_instance_id
        ORDER BY id
        LIMIT v_alloc
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id
    )
    SELECT COUNT(*) INTO v_batch_moved FROM moved;
    v_moved := v_moved + v_batch_moved;
  END LOOP;

  RETURN v_moved;
END;
$$;

-- ─── 7. RPC: validate_instance_configs_sum ───────────────────────────────────

CREATE OR REPLACE FUNCTION public.validate_instance_configs_sum(
  p_campaign_id uuid,
  p_step_id     uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sum   integer;
  v_count integer;
BEGIN
  SELECT COUNT(*), COALESCE(SUM(split_pct), 0)
  INTO v_count, v_sum
  FROM campaign_instance_configs
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id);

  IF v_count = 0 THEN
    RETURN true;
  END IF;

  IF v_sum != 100 THEN
    RAISE EXCEPTION 'A soma dos percentuais deve ser 100%%. Atual: %%%  (% instâncias)',
      v_sum, v_count;
  END IF;

  RETURN true;
END;
$$;

-- ─── 8. Grants de segurança — funções internas (service_role apenas) ──────────
-- assign_recipients_to_instances e redistribute_instance_recipients são chamadas
-- apenas por edge functions com service_role. validate_instance_configs_sum idem.
-- Revogar de anon/authenticated previne chamadas diretas via REST/RPC por clientes.

REVOKE EXECUTE ON FUNCTION public.assign_recipients_to_instances(uuid, uuid)
  FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.redistribute_instance_recipients(uuid, uuid, uuid)
  FROM anon, authenticated, public;
REVOKE EXECUTE ON FUNCTION public.validate_instance_configs_sum(uuid, uuid)
  FROM anon, authenticated, public;

GRANT EXECUTE ON FUNCTION public.assign_recipients_to_instances(uuid, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.redistribute_instance_recipients(uuid, uuid, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.validate_instance_configs_sum(uuid, uuid)
  TO service_role;
