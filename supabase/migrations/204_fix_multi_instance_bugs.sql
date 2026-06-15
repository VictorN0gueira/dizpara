BEGIN;

-- Migration 204: Correções de bugs na feature multi-instância
--
-- BUG-CRÍTICO-1: get_instance_campaign_stats usava cr.updated_at que não existe em
--   campaign_recipients — ERROR 42703 em tempo de execução. Corrigido para cr.claimed_at.
--
-- BUG-CRÍTICO-2: saveSplit() chamava assign_recipients_to_instances via authenticated
--   (REVOKED) — toda tentativa de "Salvar e redistribuir" falhava com 403.
--   Solução: nova RPC atômica update_campaign_instance_split (SECURITY DEFINER,
--   granted para authenticated), que faz DELETE+INSERT+assign em uma única transação.
--
-- BUG-ALTO-1: assign_recipients_to_instances usava UPDATE...WHERE id IN (SELECT...
--   FOR UPDATE SKIP LOCKED) — padrão inseguro, pode pular linhas ou duplicar atribuições
--   sob concorrência. Corrigido para CTE pattern (WITH locked AS (...) UPDATE ... FROM locked).
--
-- BUG-ALTO-2: claim_campaign_recipients limpava 'processando' stale mas não resetava
--   whatsapp_instance_id de instâncias em paused_error — leads ficavam presos na
--   instância com erro e nunca eram reclamados por instâncias ativas. Corrigido.
--
-- BUG-MÉDIO: validate_instance_configs_sum tinha format string errada no RAISE EXCEPTION
--   (mostrava "%80" em vez de "80%"). Corrigido com FORMAT().

-- ─── 1. Corrigir get_instance_campaign_stats ─────────────────────────────────
-- cr.updated_at não existe → usar cr.claimed_at (coluna existente) com IS NOT NULL.
-- claimed_at é setado quando o lead entra em 'processando', portanto representa
-- "quando foi tentado o envio" — aproximação correta para o período de analytics.

CREATE OR REPLACE FUNCTION public.get_instance_campaign_stats(
  p_start timestamptz,
  p_end   timestamptz
)
RETURNS TABLE(
  instance_id    uuid,
  instance_name  text,
  phone_number   text,
  sent_count     bigint,
  failed_count   bigint,
  campaign_count bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  SELECT
    wi.id                                                                      AS instance_id,
    wi.instance_name                                                           AS instance_name,
    COALESCE(wi.phone_number, '')                                              AS phone_number,
    COUNT(*) FILTER (WHERE cr.status IN ('enviado', 'abriu', 'clicou'))        AS sent_count,
    COUNT(*) FILTER (WHERE cr.status = 'falhou')                               AS failed_count,
    COUNT(DISTINCT cr.campaign_id)                                             AS campaign_count
  FROM public.whatsapp_instances wi
  JOIN public.campaign_recipients cr ON cr.whatsapp_instance_id = wi.id
  JOIN public.campaigns c             ON c.id = cr.campaign_id
  WHERE wi.org_id = public.my_org_id()
    AND cr.claimed_at IS NOT NULL
    AND cr.claimed_at >= p_start
    AND cr.claimed_at <  p_end
    AND c.org_id = public.my_org_id()
  GROUP BY wi.id, wi.instance_name, wi.phone_number
  ORDER BY sent_count DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_instance_campaign_stats(timestamptz, timestamptz) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_instance_campaign_stats(timestamptz, timestamptz) TO authenticated;

-- ─── 2. Corrigir assign_recipients_to_instances — CTE pattern ────────────────
-- O padrão UPDATE...WHERE id IN (SELECT...FOR UPDATE SKIP LOCKED) é inseguro
-- porque o subquery é executado em contexto separado do UPDATE: outra transação
-- pode pegar as mesmas linhas entre o SELECT e o UPDATE. O padrão CTE correto é
-- WITH locked AS (SELECT ... FOR UPDATE SKIP LOCKED) UPDATE ... FROM locked.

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

    -- CTE pattern: lock rows first, then update in one atomic step.
    -- Evita a janela de corrida do padrão UPDATE...WHERE id IN (SELECT...FOR UPDATE SKIP LOCKED).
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

-- ─── 3. Corrigir claim_campaign_recipients — cleanup de paused_error ──────────
-- Leads em 'processando' que expiraram (>10 min) são resetados para 'pendente'.
-- Bug: whatsapp_instance_id era mantido mesmo quando a instância está em paused_error.
-- Outra instância chamando claim com p_instance_id != A nunca conseguia pegar esses leads.
-- Fix: resetar whatsapp_instance_id = NULL para leads cujas instâncias estão em paused_error.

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
  -- Resetar 'processando' expirados de volta para 'pendente'.
  -- Para instâncias em paused_error, também limpar whatsapp_instance_id
  -- para que instâncias ativas possam reclamar esses leads.
  UPDATE public.campaign_recipients cr
  SET status            = 'pendente',
      claimed_at        = NULL,
      whatsapp_instance_id = CASE
        WHEN EXISTS (
          SELECT 1
          FROM public.campaign_instance_configs cic
          WHERE cic.instance_id = cr.whatsapp_instance_id
            AND cic.campaign_id = p_campaign_id
            AND cic.status      = 'paused_error'
        ) THEN NULL
        ELSE cr.whatsapp_instance_id
      END
  WHERE cr.campaign_id = p_campaign_id
    AND cr.status       = 'processando'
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

-- ─── 4. Corrigir validate_instance_configs_sum — format string ────────────────
-- Bug: 'Atual: %%%  (% instâncias)' mostrava "%80" em vez de "80%".
-- Em PL/pgSQL RAISE, %% é %, % é placeholder. A ordem de parsing faz
-- '%%%' = %%(literal) + %(arg) = "%80". Fix: usar FORMAT() com %s%%.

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
    RAISE EXCEPTION '%', FORMAT(
      'A soma dos percentuais deve ser 100%%. Atual: %s%% (%s instâncias)',
      v_sum, v_count
    );
  END IF;

  RETURN true;
END;
$$;

-- ─── 5. Nova RPC: update_campaign_instance_split ─────────────────────────────
-- Operação atômica para salvar a distribuição de chips a partir do frontend.
-- Resolve BUG-CRÍTICO-2: assign_recipients_to_instances é REVOKED de authenticated,
-- então o frontend não pode chamar diretamente. Esta SECURITY DEFINER pode chamar
-- internamente (roda como dono da função = postgres, não como o usuário autenticado).
--
-- Garante:
-- • Pertencimento: caller deve pertencer à org da campanha.
-- • Validação: ≥2 entries, soma = 100%, on_limit_action válido.
-- • Atomicidade: DELETE + INSERT + reset NULL + assign em uma transação.
--   Se qualquer passo falhar, tudo reverte (sem estado intermediário inconsistente).
-- • Reset: leads pendentes têm whatsapp_instance_id resetado para NULL antes
--   do assign, garantindo redistribuição com a nova configuração.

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
  v_entry    jsonb;
  v_sum      integer;
  v_count    integer;
BEGIN
  -- 1. Verificar pertencimento à org
  IF NOT EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE id = p_campaign_id AND org_id = public.my_org_id()
  ) THEN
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

  -- 3. Deletar configurações antigas
  DELETE FROM public.campaign_instance_configs
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id);

  -- 4. Inserir novas configurações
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

  -- 5. Resetar whatsapp_instance_id dos leads pendentes para forçar redistribuição
  --    com a nova configuração (assign apenas toca leads com whatsapp_instance_id = NULL)
  UPDATE public.campaign_recipients
  SET whatsapp_instance_id = NULL
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
    AND status = 'pendente';

  -- 6. Redistribuir leads pendentes com a nova distribuição
  PERFORM public.assign_recipients_to_instances(p_campaign_id, p_step_id);
END;
$$;

REVOKE ALL ON FUNCTION public.update_campaign_instance_split(uuid, jsonb, text, uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.update_campaign_instance_split(uuid, jsonb, text, uuid) TO authenticated;

COMMIT;
