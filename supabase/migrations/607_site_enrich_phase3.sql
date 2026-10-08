-- 607 — Fase 3 do enriquecimento de leads pelo site: interruptor NO BANCO, RPCs do usuário e permissão can_enrich_leads.
-- Aplicar com: psql -v ON_ERROR_STOP=1 -1 (uma transação). NÃO colocar BEGIN/COMMIT aqui.
--
-- 1) Interruptor no banco (`site_enrich_config`, uma linha): `enabled` + `effective_at` (vigência do texto legal, 30 dias depois do aviso) +
--    `early_org_ids` (organizações que podem usar ANTES da vigência — a organização de teste do dono). Fonte única para o gancho de
--    captura, o worker, o botão da tela e a RPC do usuário; abre para TODOS sozinho quando `effective_at` passa, sem recriar contêiner e sem
--    deploy. Desligar = `site_enrich_set_config(false)` (só desliga: a vigência e as antecipadas ficam). Abrir para TODOS na hora (vigência
--    já passada) exige `p_open_now => true` de propósito: o texto legal tem aviso de 30 dias e um erro de data não pode furá-lo. Cada
--    mudança deixa um evento append-only (só o estado; sem dado pessoal).
-- 2) `enqueue_lead_enrichment` ganha UMA checagem (organização habilitada) e o intervalo mínimo da releitura forçada — cópia da 606
--    + poucas linhas, conferida por diff.
-- 3) `request_lead_enrichment(p_lead_ids)` (botão "Enriquecer pelo site"): org derivada de `my_org_id()` (NUNCA do cliente), pagamento em dia,
--    permissão `can_enrich_leads`, limite de 10 pedidos/min por usuário (e 30/min por organização) e 200 leads por pedido; relê dentro da
--    janela de 30 dias (clique explícito) mas no mínimo 24 h depois da última leitura do mesmo lead, e NÃO ignora a cota, o bloqueio por
--    pedido do dono do site nem o opt-out. `get_my_site_enrich_status()` alimenta a tela.
-- 4) `has_permission` reescrita (definição VIVA de 2026-10-08 + `can_enrich_leads` na lista padrão de membro, como as demais permissões de
--    uso do dia a dia) e o espelho `api_profile_has_permission` (565, definição VIVA idêntica à da 565) com a mesma chave. Espelhos fora do
--    banco: `_shared/permissions.ts`, `OrgContext.hasPermission`, `PermissionKey` e o painel de membros.

SET lock_timeout = '3s';

-- ── 1) interruptor ───────────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.site_enrich_config (
  id            boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled       boolean NOT NULL DEFAULT false,
  effective_at  timestamptz,
  early_org_ids uuid[] NOT NULL DEFAULT '{}',
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.site_enrich_config (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.site_enrich_config_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enabled         boolean NOT NULL,
  effective_at    timestamptz,
  early_org_count integer NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.site_enrich_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_enrich_config_events ENABLE ROW LEVEL SECURITY;
-- O default privileges do Supabase dá ALL ao service_role em tabela nova: revogado EXPLICITAMENTE. Mudanças só pela função abaixo
-- (que deixa o evento); a trilha só acrescenta.
REVOKE ALL ON public.site_enrich_config FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.site_enrich_config_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.site_enrich_config TO service_role;
GRANT SELECT ON public.site_enrich_config_events TO service_role;

COMMENT ON TABLE public.site_enrich_config IS
  'Interruptor único do enriquecimento de leads pelo site: enabled + vigência (effective_at) + organizações antecipadas. Só muda por site_enrich_set_config.';
COMMENT ON TABLE public.site_enrich_config_events IS 'Trilha append-only das mudanças do interruptor (estado, sem dado pessoal).';

CREATE OR REPLACE FUNCTION public.site_enrich_enabled_for(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT c.enabled AND p_org_id IS NOT NULL
            AND (p_org_id = ANY (c.early_org_ids) OR (c.effective_at IS NOT NULL AND now() >= c.effective_at))
     FROM public.site_enrich_config c WHERE c.id),
    false);
$$;

-- Administração (service_role / supabase_admin): liga, desliga, define a vigência e as organizações antecipadas.
--  · Desligar (p_enabled = false) SÓ desliga: a vigência e as antecipadas continuam gravadas. Religar (p_enabled = true) grava de novo o que for
--    passado, então informe a vigência e as antecipadas outra vez (os padrões são NULL e '{}').
--  · Ligar com vigência JÁ PASSADA abre para todas as organizações na hora: exige p_open_now => true (trava contra erro de data, o texto
--    legal tem aviso de 30 dias). Vigência futura, ausente ou só antecipadas não precisam dele.
--  · Upsert: se a linha única sumisse (só o dono do banco consegue apagá-la), a função a recria em vez de devolver ok sem efeito.
CREATE OR REPLACE FUNCTION public.site_enrich_set_config(
  p_enabled boolean, p_effective_at timestamptz DEFAULT NULL, p_early_org_ids uuid[] DEFAULT '{}', p_open_now boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_early uuid[] := COALESCE(p_early_org_ids, '{}');
  v_cfg   public.site_enrich_config;
BEGIN
  IF p_enabled IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'enabled_required');
  END IF;
  IF p_enabled THEN
    IF p_effective_at IS NOT NULL AND p_effective_at <= now() AND NOT COALESCE(p_open_now, false) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'open_now_required');
    END IF;
    INSERT INTO public.site_enrich_config AS c (id, enabled, effective_at, early_org_ids, updated_at)
    VALUES (true, true, p_effective_at, v_early, now())
    ON CONFLICT (id) DO UPDATE SET enabled = true, effective_at = EXCLUDED.effective_at, early_org_ids = EXCLUDED.early_org_ids, updated_at = now()
    RETURNING c.* INTO v_cfg;
  ELSE
    INSERT INTO public.site_enrich_config AS c (id, enabled, updated_at) VALUES (true, false, now())
    ON CONFLICT (id) DO UPDATE SET enabled = false, updated_at = now()
    RETURNING c.* INTO v_cfg;
  END IF;
  INSERT INTO public.site_enrich_config_events (enabled, effective_at, early_org_count)
  VALUES (v_cfg.enabled, v_cfg.effective_at, cardinality(v_cfg.early_org_ids));
  RETURN jsonb_build_object('ok', true, 'enabled', v_cfg.enabled, 'effective_at', v_cfg.effective_at, 'early_orgs', cardinality(v_cfg.early_org_ids));
END;
$$;

-- ── 2) enqueue: cópia da 606 + a checagem de organização habilitada (NOVO 607) ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.enqueue_lead_enrichment(
  p_org_id uuid, p_lead_ids uuid[], p_priority integer DEFAULT 0, p_force boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_max_batch  CONSTANT integer := 500;
  c_window_days CONSTANT integer := 30;
  -- NOVO 607: a releitura forçada (botão da tela) fura a janela de 30 dias, mas não vira martelo: no mínimo 24 h desde a última leitura
  c_force_min_hours CONSTANT integer := 24;
  v_month    date := (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo'))::date;
  v_limit    integer;
  v_used     integer;
  v_enqueued integer := 0;
BEGIN
  IF p_org_id IS NULL OR p_lead_ids IS NULL OR cardinality(p_lead_ids) = 0 THEN
    RETURN jsonb_build_object('ok', true, 'enqueued', 0);
  END IF;
  IF cardinality(p_lead_ids) > c_max_batch THEN
    RETURN jsonb_build_object('ok', false, 'error', 'batch_too_large');
  END IF;
  IF public.check_subscription_active(p_org_id) IS DISTINCT FROM 'ok' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'payment_required');
  END IF;
  -- NOVO 607: interruptor do banco (ligado + vigência do texto legal ou organização antecipada)
  IF NOT public.site_enrich_enabled_for(p_org_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_enabled');
  END IF;

  v_limit := public.get_org_resource_limit(p_org_id, 'lead_enrichment_monthly');

  -- Trava a linha do contador (org+mês) com FOR UPDATE: duas chamadas simultâneas (2 abas, retentativa) leem a mesma contagem se o
  -- lock for compartilhado (CLAUDE.md). A ordem de locks é contador -> fila; settle trava fila -> contador, mas só MODIFICA a linha
  -- da fila depois do contador, então o índice único da fila nunca espera por ele (sem ciclo).
  INSERT INTO public.lead_enrichment_usage_monthly (org_id, month_start, count) VALUES (p_org_id, v_month, 0) ON CONFLICT DO NOTHING;
  SELECT count INTO v_used FROM public.lead_enrichment_usage_monthly WHERE org_id = p_org_id AND month_start = v_month FOR UPDATE;

  IF v_used >= v_limit THEN
    RETURN jsonb_build_object('ok', true, 'enqueued', 0, 'quota_exhausted', true, 'quota_limit', v_limit, 'quota_used', v_used);
  END IF;

  WITH cand AS (
    SELECT l.id FROM public.leads l
    WHERE l.id = ANY (p_lead_ids)
      AND l.org_id = p_org_id
      AND l.lgpd_erased_at IS NULL
      AND l.website IS NOT NULL AND btrim(l.website) <> ''
      -- NOVO 606: o dono do site pediu para não ser lido
      AND NOT public._site_enrich_blocked(l.website)
      -- quem pediu para parar, está em pausa ou foi descartado não ganha canal novo nem gasta cota
      AND l.unsubscribed_email IS NOT TRUE AND l.unsubscribed_whatsapp IS NOT TRUE AND l.contact_pause_at IS NULL AND l.status <> 'descartado'
      AND (l.site_enriched_at IS NULL OR l.site_enriched_at < now() - CASE WHEN p_force THEN make_interval(hours => c_force_min_hours) ELSE make_interval(days => c_window_days) END)
      -- o filtro de "já está na fila" vem ANTES do LIMIT: com 5 vagas e os 5 primeiros ids já enfileirados, o ON CONFLICT descartaria
      -- todos depois do corte e nenhum lead novo entraria
      AND NOT EXISTS (SELECT 1 FROM public.lead_enrichment_queue a WHERE a.lead_id = l.id AND a.status IN ('pending', 'processing'))
    ORDER BY array_position(p_lead_ids, l.id)
    LIMIT v_limit - v_used
  ), ins AS (
    INSERT INTO public.lead_enrichment_queue (org_id, lead_id, priority, quota_month)
    SELECT p_org_id, cand.id, least(greatest(COALESCE(p_priority, 0), -100), 100), v_month FROM cand
    ON CONFLICT (lead_id) WHERE status IN ('pending', 'processing') DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_enqueued FROM ins;

  IF v_enqueued > 0 THEN
    UPDATE public.lead_enrichment_usage_monthly SET count = count + v_enqueued WHERE org_id = p_org_id AND month_start = v_month;
  END IF;

  RETURN jsonb_build_object('ok', true, 'enqueued', v_enqueued, 'quota_limit', v_limit, 'quota_used', v_used + v_enqueued);
END;
$$;

-- ── 3) RPCs do usuário ───────────────────────────────────────────────────────────────────────────────────────────────────────
-- Estado para a tela: o botão só aparece se `enabled` e `can_enrich`. A cota é a da organização (mês de Brasília).
CREATE OR REPLACE FUNCTION public.get_my_site_enrich_status()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org   uuid := public.my_org_id();
  v_month date := (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo'))::date;
BEGIN
  IF v_org IS NULL OR auth.uid() IS NULL THEN
    RETURN jsonb_build_object('enabled', false, 'can_enrich', false);
  END IF;
  RETURN jsonb_build_object(
    'enabled', public.site_enrich_enabled_for(v_org),
    'can_enrich', public.has_permission('can_enrich_leads'),
    'quota_limit', public.get_org_resource_limit(v_org, 'lead_enrichment_monthly'),
    'quota_used', COALESCE((SELECT m.count FROM public.lead_enrichment_usage_monthly m WHERE m.org_id = v_org AND m.month_start = v_month), 0)
  );
END;
$$;

-- "Enriquecer pelo site": a organização vem do perfil de quem chama (auth.uid()), nunca de parâmetro. Chama o enqueue interno (que filtra
-- por organização, recusa opt-out/descartado/lead apagado/domínio bloqueado e cobra a cota), relendo dentro da janela de 30 dias mas
-- no mínimo 24 h depois da última leitura do lead. Limites: 10 pedidos/min por usuário e 30/min por organização (um time grande não
-- soma 10 por pessoa); 200 leads por pedido.
CREATE OR REPLACE FUNCTION public.request_lead_enrichment(p_lead_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_max_batch CONSTANT integer := 200;
  v_org uuid := public.my_org_id();
BEGIN
  PERFORM public.assert_org_payment_ok();   -- 42501 "Você não tem permissão: a assinatura…" para quem não está em dia
  IF v_org IS NULL OR auth.uid() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_authenticated');
  END IF;
  IF NOT public.has_permission('can_enrich_leads') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden');
  END IF;
  IF p_lead_ids IS NULL OR cardinality(p_lead_ids) = 0 THEN
    RETURN jsonb_build_object('ok', true, 'enqueued', 0);
  END IF;
  IF cardinality(p_lead_ids) > c_max_batch THEN
    RETURN jsonb_build_object('ok', false, 'error', 'batch_too_large', 'max', c_max_batch);
  END IF;
  IF NOT public.check_rate_limit('enrich_req:' || auth.uid()::text, 10, 60) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;
  IF NOT public.check_rate_limit('enrich_req_org:' || v_org::text, 30, 60) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;
  RETURN public.enqueue_lead_enrichment(v_org, p_lead_ids, 10, true);
END;
$$;

-- ── 4) has_permission: definição VIVA (2026-10-08) + can_enrich_leads na lista padrão de membro ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.has_permission(p_key text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    (
      SELECT
        CASE
          WHEN p.role = 'owner' THEN true
          WHEN (p.permissions ->> p_key) IS NOT NULL THEN (p.permissions ->> p_key)::boolean
          WHEN p.role = 'admin' THEN true
          ELSE p_key IN (
            'can_manage_campaigns', 'can_manage_forms', 'can_access_radar',
            'can_access_pipeline', 'can_access_calendar', 'can_access_smart_lists',
            'can_enrich_leads'
          )
        END
      FROM public.profiles p
      WHERE p.id = auth.uid()
    ),
    false
  );
$$;

-- Espelho de has_permission para um perfil ARBITRÁRIO (validate_api_token roda como service_role). Definição VIVA (2026-10-08) idêntica à da
-- 565 + a chave nova na lista padrão de membro; nenhum escopo da API usa can_enrich_leads, é só para os dois nunca divergirem.
-- CREATE OR REPLACE com a MESMA assinatura preserva o ACL (só service_role) — conferido no bloco de verificação.
CREATE OR REPLACE FUNCTION public.api_profile_has_permission(p_role text, p_permissions jsonb, p_key text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_role = 'owner' THEN true
    WHEN (p_permissions ->> p_key) IS NOT NULL THEN (p_permissions ->> p_key)::boolean
    WHEN p_role = 'admin' THEN true
    ELSE p_key IN (
      'can_manage_campaigns', 'can_manage_forms', 'can_access_radar',
      'can_access_pipeline', 'can_access_calendar', 'can_access_smart_lists',
      'can_enrich_leads'
    )
  END;
$$;

-- ── privilégios ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.site_enrich_enabled_for(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.site_enrich_set_config(boolean, timestamptz, uuid[], boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.site_enrich_enabled_for(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.site_enrich_set_config(boolean, timestamptz, uuid[], boolean) TO service_role;
-- As duas RPCs do usuário: só usuário logado (anon e PUBLIC nomeados — REVOKE de uma só é no-op silencioso neste projeto)
REVOKE ALL ON FUNCTION public.get_my_site_enrich_status() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.request_lead_enrichment(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_site_enrich_status() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_lead_enrichment(uuid[]) TO authenticated, service_role;

-- ── verificação ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  f text;
  r text;
BEGIN
  FOREACH f IN ARRAY ARRAY['site_enrich_config', 'site_enrich_config_events'] LOOP
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_table_privilege(r, 'public.' || f, 'SELECT') OR has_table_privilege(r, 'public.' || f, 'INSERT')
         OR has_table_privilege(r, 'public.' || f, 'UPDATE') OR has_table_privilege(r, 'public.' || f, 'DELETE') THEN
        RAISE EXCEPTION '607: % ainda tem acesso a public.%', r, f;
      END IF;
    END LOOP;
    IF has_table_privilege('service_role', 'public.' || f, 'INSERT') OR has_table_privilege('service_role', 'public.' || f, 'UPDATE')
       OR has_table_privilege('service_role', 'public.' || f, 'DELETE') THEN
      RAISE EXCEPTION '607: service_role escreve direto em public.% (só pela função de configuração)', f;
    END IF;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || f)::regclass) THEN
      RAISE EXCEPTION '607: RLS desligada em %', f;
    END IF;
  END LOOP;

  FOREACH f IN ARRAY ARRAY['public.site_enrich_enabled_for(uuid)', 'public.site_enrich_set_config(boolean, timestamptz, uuid[], boolean)',
                           'public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean)',
                           'public.api_profile_has_permission(text, jsonb, text)'] LOOP
    FOREACH r IN ARRAY ARRAY['public', 'anon', 'authenticated'] LOOP
      IF has_function_privilege(r, f, 'EXECUTE') THEN
        RAISE EXCEPTION '607: % ainda executa %', r, f;
      END IF;
    END LOOP;
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION '607: service_role perdeu o EXECUTE de %', f;
    END IF;
  END LOOP;

  FOREACH f IN ARRAY ARRAY['public.get_my_site_enrich_status()', 'public.request_lead_enrichment(uuid[])'] LOOP
    IF has_function_privilege('public', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION '607: anon/PUBLIC ainda executa %', f;
    END IF;
    IF NOT has_function_privilege('authenticated', f, 'EXECUTE') THEN
      RAISE EXCEPTION '607: authenticated não executa %', f;
    END IF;
  END LOOP;

  -- has_permission continua chamável por quem chama (usada em políticas e RPCs) e não ganhou sobrecarga
  IF NOT has_function_privilege('authenticated', 'public.has_permission(text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.has_permission(text)', 'EXECUTE')
     OR has_function_privilege('public', 'public.has_permission(text)', 'EXECUTE')
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'has_permission') <> 1 THEN
    RAISE EXCEPTION '607: has_permission perdeu o ACL ou ganhou sobrecarga';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('enqueue_lead_enrichment', 'site_enrich_set_config', 'site_enrich_enabled_for', 'request_lead_enrichment', 'get_my_site_enrich_status',
                        'api_profile_has_permission')) <> 6 THEN
    RAISE EXCEPTION '607: apareceu uma sobrecarga';
  END IF;
  IF NOT public.api_profile_has_permission('member', '{}'::jsonb, 'can_enrich_leads') OR public.api_profile_has_permission('member', '{}'::jsonb, 'can_export_leads') THEN
    RAISE EXCEPTION '607: api_profile_has_permission perdeu a regra padrão de membro';
  END IF;
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean)'::regprocedure) NOT LIKE '%site_enrich_enabled_for(p_org_id)%'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean)'::regprocedure) NOT LIKE '%_site_enrich_blocked(l.website)%' THEN
    RAISE EXCEPTION '607: enqueue perdeu a checagem de habilitação ou a de domínio bloqueado';
  END IF;
  IF (SELECT enabled FROM public.site_enrich_config WHERE id) IS DISTINCT FROM false
     AND (SELECT count(*) FROM public.site_enrich_config_events) = 0 THEN
    RAISE EXCEPTION '607: o interruptor nasceu ligado sem passar por site_enrich_set_config';
  END IF;
END $$;

RESET lock_timeout;
NOTIFY pgrst, 'reload schema';
