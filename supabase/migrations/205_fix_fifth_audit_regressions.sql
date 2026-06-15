BEGIN;

-- Migration 205: Correções da quinta auditoria — regressões e novos achados
--
-- REGRESSÕES CRÍTICAS introduzidas pela migration 204:
--
-- REG-1 (CRÍTICO): claim_campaign_recipients perdeu 3 proteções da migration 202+201:
--   a) filtro AND (p_step_id IS NULL OR step_id = p_step_id) no cleanup UPDATE (BUG-310)
--   b) filtro AND (p_instance_id IS NULL OR whatsapp_instance_id = p_instance_id) no cleanup UPDATE (BUG-310)
--   c) guard my_org_id() no início da função (migration 201)
--
-- REG-2 (CRÍTICO/ALTO): assign_recipients_to_instances reverteu status='active' para
--   status != 'paused_user', incluindo chips paused_limit e paused_error (BUG-302)
--
-- REG-3 (ALTO): validate_instance_configs_sum perdeu guard my_org_id() da migration 201
--   (permite information disclosure via mensagem de EXCEPTION de orgs alheias)
--
-- NOVOS ACHADOS:
--
-- NOVO-1 (CRÍTICO): update_campaign_instance_split não valida ownership de instance_ids
--   em p_entries — IDOR: um atacante pode usar instâncias de outra org. Fix: validar cada
--   instance_id contra my_org_id() antes do INSERT. Também adiciona advisory lock para
--   serializar saves concorrentes da mesma campanha.
--
-- NOVO-2 (ALTO): redistribute_instance_recipients usa padrão UPDATE...WHERE id IN (SELECT
--   FOR UPDATE SKIP LOCKED) — janela de corrida entre SELECT e UPDATE. Fix: CTE pattern.

-- ─── REG-1 + REG-2 + REG-3: Restaurar claim_campaign_recipients completo ───
-- Estado final correto combina:
--   • guard my_org_id() (migration 201)
--   • filtros p_step_id + p_instance_id no cleanup (migration 202 / BUG-310)
--   • lógica paused_error de reset de whatsapp_instance_id (migration 204)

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
  -- Guard: verificar que a campanha pertence à org do caller (defesa em profundidade).
  -- my_org_id() retorna NULL para service_role — neste caso pular o check.
  IF public.my_org_id() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE id = p_campaign_id AND org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Campanha não encontrada ou sem permissão';
  END IF;

  -- Resetar 'processando' expirados (>10 min) de volta para 'pendente'.
  -- Filtros p_step_id e p_instance_id previnem que instância A resets leads de instância B.
  -- Para chips paused_error: limpar whatsapp_instance_id = NULL para que chips ativos
  -- possam reclamar esses leads (sem o NULL eles nunca passam no filtro p_instance_id).
  UPDATE public.campaign_recipients cr
  SET status               = 'pendente',
      claimed_at           = NULL,
      whatsapp_instance_id = CASE
        WHEN EXISTS (
          SELECT 1 FROM public.campaign_instance_configs cic
          WHERE cic.instance_id = cr.whatsapp_instance_id
            AND cic.campaign_id = p_campaign_id
            AND cic.status      = 'paused_error'
        ) THEN NULL
        ELSE cr.whatsapp_instance_id
      END
  WHERE cr.campaign_id = p_campaign_id
    AND cr.status       = 'processando'
    AND (p_step_id IS NULL OR cr.step_id = p_step_id)
    AND (p_instance_id IS NULL OR cr.whatsapp_instance_id = p_instance_id)
    AND cr.claimed_at   < NOW() - INTERVAL '10 minutes';

  RETURN QUERY
  WITH to_claim AS (
    SELECT cr.id
    FROM public.campaign_recipients cr
    WHERE cr.campaign_id = p_campaign_id
      AND cr.status       = 'pendente'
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

-- ─── REG-2: Restaurar assign_recipients_to_instances com status = 'active' ──
-- Migration 204 reverteu o filtro para status != 'paused_user'.
-- Estado correto (conforme BUG-302 / migration 202): status = 'active'.
-- Mantém o CTE pattern de locking da migration 204.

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

  -- Apenas chips 'active' — exclui paused_user, paused_limit e paused_error.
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

    -- CTE pattern: lock rows first, then update atomically (sem janela de corrida).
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

-- ─── REG-3: Restaurar validate_instance_configs_sum com guard my_org_id() ──
-- Migration 204 removeu o guard da migration 201. Sem o guard, um atacante
-- pode inferir a soma/contagem de configs de campanha alheia via mensagem de EXCEPTION.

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
  IF public.my_org_id() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE id = p_campaign_id AND org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Campanha não encontrada ou sem permissão';
  END IF;

  SELECT COUNT(*), COALESCE(SUM(split_pct), 0)
  INTO v_count, v_sum
  FROM campaign_instance_configs
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id);

  IF v_count = 0 THEN
    RETURN true;
  END IF;

  IF v_sum != 100 THEN
    RAISE EXCEPTION '%', FORMAT(
      'A soma dos percentuais deve ser 100%%. Atual: %s%% (%s instâncias)',
      v_sum, v_count
    );
  END IF;

  RETURN true;
END;
$$;

-- ─── NOVO-1: update_campaign_instance_split — validar ownership + advisory lock ──
-- Problema: a função verifica campaign_id mas não valida cada instance_id recebido
-- em p_entries. Um atacante pode enviar instance_ids de outra org.
-- Fix: verificar ownership antes do INSERT; advisory lock serializa saves concorrentes.

CREATE OR REPLACE FUNCTION public.update_campaign_instance_split(
  p_campaign_id     uuid,
  p_entries         jsonb,    -- [{instance_id: uuid, split_pct: int, sort_order: int}]
  p_on_limit_action text,
  p_step_id         uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_entry      jsonb;
  v_sum        integer;
  v_count      integer;
  v_org_id     uuid;
  v_inst_id    uuid;
BEGIN
  -- 0. Advisory lock por campanha — serializa saves concorrentes sem deadlock.
  -- O lock é liberado automaticamente no fim da transação.
  PERFORM pg_advisory_xact_lock(hashtext(p_campaign_id::text));

  -- 1. Verificar pertencimento à org e obter org_id para validação de instâncias
  SELECT org_id INTO v_org_id
  FROM public.campaigns
  WHERE id = p_campaign_id AND org_id = public.my_org_id();

  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Campanha não encontrada ou sem permissão';
  END IF;

  -- 2. Validar entries
  v_count := jsonb_array_length(p_entries);
  IF v_count < 2 THEN
    RAISE EXCEPTION 'São necessários pelo menos 2 chips para distribuição multi-instância';
  END IF;

  SELECT COALESCE(SUM((e->>'split_pct')::int), 0)
  INTO v_sum
  FROM jsonb_array_elements(p_entries) AS e;

  IF v_sum != 100 THEN
    RAISE EXCEPTION '%', FORMAT(
      'A soma dos percentuais deve ser 100%%. Atual: %s%% (%s instâncias)',
      v_sum, v_count
    );
  END IF;

  IF p_on_limit_action NOT IN ('wait', 'redistribute') THEN
    RAISE EXCEPTION 'on_limit_action inválido: %', p_on_limit_action;
  END IF;

  -- 3. Validar ownership de cada instance_id antes de qualquer mutação (IDOR guard)
  FOR v_entry IN SELECT * FROM jsonb_array_elements(p_entries)
  LOOP
    v_inst_id := (v_entry->>'instance_id')::uuid;
    IF NOT EXISTS (
      SELECT 1 FROM public.whatsapp_instances
      WHERE id = v_inst_id AND org_id = v_org_id
    ) THEN
      RAISE EXCEPTION 'Instância % não encontrada ou não pertence à sua organização', v_inst_id;
    END IF;
  END LOOP;

  -- 4. Deletar configurações antigas
  DELETE FROM public.campaign_instance_configs
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id);

  -- 5. Inserir novas configurações
  FOR v_entry IN SELECT * FROM jsonb_array_elements(p_entries)
  LOOP
    INSERT INTO public.campaign_instance_configs(
      campaign_id, step_id, instance_id, split_pct, sort_order, on_limit_action, status
    ) VALUES (
      p_campaign_id,
      p_step_id,
      (v_entry->>'instance_id')::uuid,
      (v_entry->>'split_pct')::int,
      (v_entry->>'sort_order')::int,
      p_on_limit_action,
      'active'
    );
  END LOOP;

  -- 6. Resetar whatsapp_instance_id dos leads pendentes (força redistribuição)
  UPDATE public.campaign_recipients
  SET whatsapp_instance_id = NULL
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
    AND status = 'pendente';

  -- 7. Redistribuir leads pendentes com a nova distribuição
  PERFORM public.assign_recipients_to_instances(p_campaign_id, p_step_id);
END;
$$;

REVOKE ALL ON FUNCTION public.update_campaign_instance_split(uuid, jsonb, text, uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.update_campaign_instance_split(uuid, jsonb, text, uuid) TO authenticated;

-- ─── NOVO-2: redistribute_instance_recipients — CTE pattern ─────────────────
-- O padrão UPDATE...WHERE id IN (SELECT FOR UPDATE SKIP LOCKED) tem janela de corrida.
-- Fix: CTE pattern (WITH locked AS ... UPDATE ... FROM locked) — idêntico ao assign.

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

    -- CTE pattern seguro (substitui UPDATE...WHERE id IN (SELECT FOR UPDATE SKIP LOCKED))
    WITH locked AS (
      SELECT id
      FROM campaign_recipients
      WHERE campaign_id = p_campaign_id
        AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
        AND status = 'pendente'
        AND whatsapp_instance_id = p_from_instance_id
      ORDER BY id
      LIMIT v_alloc
      FOR UPDATE SKIP LOCKED
    ),
    moved AS (
      UPDATE campaign_recipients cr
      SET whatsapp_instance_id = v_config.instance_id
      FROM locked
      WHERE cr.id = locked.id
      RETURNING cr.id
    )
    SELECT COUNT(*) INTO v_batch_moved FROM moved;
    v_moved := v_moved + v_batch_moved;
  END LOOP;

  RETURN v_moved;
END;
$$;

COMMIT;
