-- ─────────────────────────────────────────────────────────────────────────────
-- 191: Radar de Oportunidades — monitores + triagem + limites
--
-- Feature ADITIVA: o cliente cria "monitores" (nicho + região) que o cron varre
-- semanalmente, trazendo negócios novos do Google Maps para uma Caixa de
-- Oportunidades. A busca manual atual NÃO é alterada.
--
-- Design-chave:
--   • Leads do Radar moram na própria tabela `leads` com source='google_maps'
--     (preserva o dedup por place_id contra busca manual e outros monitores) +
--     radar_status='pendente' para a triagem. NÃO usamos source='radar' justamente
--     para o índice leads_org_source_dedup cobrir tudo.
--   • Cota é descontada na varredura (pelo collect-leads, igual à busca manual).
--   • Aceitar → radar_status='aceito' + dispara lead_created (automações). Recusar →
--     radar_status='arquivado' (NÃO devolve cota; anti-burla).
--   • Limite de monitores ativos por plano (server-side, mesmo padrão da 031/098).
-- ─────────────────────────────────────────────────────────────────────────────

-- ══════════════════════════════════════════════════════════════════════════════
-- 1. Limite por plano: estende plan_resource_limit com 'radar_monitors'
--    (preserva os valores vigentes de email_configs/whatsapp_instances da mig 098)
--    Sync com src/contexts/OrgContext.tsx (MONITOR_LIMITS)
-- ══════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.plan_resource_limit(
  p_plan     TEXT,
  p_resource TEXT
) RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN p_resource = 'email_configs' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 10
        ELSE 1
      END
    WHEN p_resource = 'whatsapp_instances' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 5
        ELSE 0
      END
    WHEN p_resource = 'radar_monitors' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 9999
        ELSE 1
      END
    ELSE 0
  END;
$$;

GRANT EXECUTE ON FUNCTION public.plan_resource_limit(text, text) TO authenticated, service_role;

-- ══════════════════════════════════════════════════════════════════════════════
-- 2. Tabela radar_monitors
-- ══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.radar_monitors (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by   uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  query        text NOT NULL,
  location     text NOT NULL,
  max_per_scan integer NOT NULL DEFAULT 15 CHECK (max_per_scan BETWEEN 1 AND 50),
  active       boolean NOT NULL DEFAULT true,
  scanning     boolean NOT NULL DEFAULT false,    -- lock anti-concorrência
  last_scan_at  timestamptz,
  next_scan_at  timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- Busca do cron: monitores ativos prontos para varrer
CREATE INDEX IF NOT EXISTS idx_radar_monitors_due
  ON public.radar_monitors (next_scan_at)
  WHERE active = true AND scanning = false;

-- Listagem por org
CREATE INDEX IF NOT EXISTS idx_radar_monitors_org
  ON public.radar_monitors (org_id, created_at DESC);

-- ══════════════════════════════════════════════════════════════════════════════
-- 3. RLS — usuário só enxerga/gerencia monitores da própria org
-- ══════════════════════════════════════════════════════════════════════════════
ALTER TABLE public.radar_monitors ENABLE ROW LEVEL SECURITY;

CREATE POLICY "radar_monitors_select" ON public.radar_monitors
  FOR SELECT USING (org_id = public.my_org_id());

CREATE POLICY "radar_monitors_insert" ON public.radar_monitors
  FOR INSERT WITH CHECK (org_id = public.my_org_id());

CREATE POLICY "radar_monitors_update" ON public.radar_monitors
  FOR UPDATE USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

CREATE POLICY "radar_monitors_delete" ON public.radar_monitors
  FOR DELETE USING (org_id = public.my_org_id());

-- ══════════════════════════════════════════════════════════════════════════════
-- 4. Colunas de triagem na tabela leads (aditivas — leads existentes ficam NULL)
-- ══════════════════════════════════════════════════════════════════════════════
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS radar_status text
    CHECK (radar_status IS NULL OR radar_status IN ('pendente', 'aceito', 'arquivado'));
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS radar_monitor_id uuid REFERENCES public.radar_monitors(id) ON DELETE SET NULL;

-- Índice da Caixa de Oportunidades (só pendentes)
CREATE INDEX IF NOT EXISTS idx_leads_radar_inbox
  ON public.leads (org_id, radar_monitor_id)
  WHERE radar_status = 'pendente';

-- ══════════════════════════════════════════════════════════════════════════════
-- 5. Trigger: limite de monitores ATIVOS por plano (server-side)
-- ══════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.enforce_radar_monitor_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan  text;
  v_limit integer;
  v_count integer;
BEGIN
  -- Só conta para o limite quando o monitor está/ficará ativo
  IF NEW.active IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  SELECT plan INTO v_plan
  FROM public.organizations
  WHERE id = NEW.org_id
  FOR SHARE;

  IF v_plan IS NULL THEN
    RAISE EXCEPTION 'Organização não encontrada (org_id=%)', NEW.org_id
      USING errcode = 'foreign_key_violation';
  END IF;

  v_limit := public.plan_resource_limit(v_plan, 'radar_monitors');

  SELECT count(*) INTO v_count
  FROM public.radar_monitors
  WHERE org_id = NEW.org_id
    AND active = true
    AND id <> NEW.id;   -- não conta a própria linha (relevante em UPDATE)

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % monitor(es) ativo(s) do Radar atingido para o plano %. Pause um existente ou faça upgrade.',
      v_limit, v_plan
      USING errcode = 'check_violation',
            hint = 'plan_limit_exceeded:radar_monitors';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_radar_monitor_limit ON public.radar_monitors;
CREATE TRIGGER trg_enforce_radar_monitor_limit
  BEFORE INSERT OR UPDATE OF active ON public.radar_monitors
  FOR EACH ROW EXECUTE FUNCTION public.enforce_radar_monitor_limit();

-- ══════════════════════════════════════════════════════════════════════════════
-- 6. RPCs de triagem (Caixa de Oportunidades) — SECURITY DEFINER, escopo por org
-- ══════════════════════════════════════════════════════════════════════════════

-- Aceitar: marca como 'aceito' e dispara lead_created (automações rodam no aceite).
-- Os leads do radar entram com status='novo' já — aqui só liberamos para o fluxo.
CREATE OR REPLACE FUNCTION public.radar_accept_opportunity(p_lead_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org   uuid := public.my_org_id();
  v_url   text;
  v_token text;
  v_count integer := 0;
  v_rec   record;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Sem organização ativa' USING errcode = 'check_violation';
  END IF;

  -- Credenciais internas do Vault (sem segredo hardcoded — ver migração 190)
  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  SELECT decrypted_secret INTO v_token
    FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  FOR v_rec IN
    UPDATE public.leads
       SET radar_status = 'aceito'
     WHERE id = ANY(p_lead_ids)
       AND org_id = v_org
       AND radar_status = 'pendente'
    RETURNING id, org_id
  LOOP
    v_count := v_count + 1;
    -- Dispara lead_created para as automações (fire-and-forget via pg_net).
    -- Só quando há credenciais configuradas; falha de rede não desfaz o aceite.
    IF v_url IS NOT NULL AND v_token IS NOT NULL THEN
      PERFORM net.http_post(
        url     := v_url || '/functions/v1/trigger-processor',
        headers := jsonb_build_object(
          'Content-Type',    'application/json',
          'X-Internal-Token', v_token
        ),
        body    := jsonb_build_object(
          'event',   'lead_created',
          'lead_id', v_rec.id::text,
          'org_id',  v_rec.org_id::text
        )::text
      );
    END IF;
  END LOOP;

  RETURN v_count;
END;
$$;

-- Arquivar (recusar): marca como 'arquivado'. NÃO devolve cota (anti-burla).
CREATE OR REPLACE FUNCTION public.radar_archive_opportunity(p_lead_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org   uuid := public.my_org_id();
  v_count integer;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Sem organização ativa' USING errcode = 'check_violation';
  END IF;

  UPDATE public.leads
     SET radar_status = 'arquivado'
   WHERE id = ANY(p_lead_ids)
     AND org_id = v_org
     AND radar_status = 'pendente';

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.radar_accept_opportunity(uuid[])  FROM public, anon;
REVOKE ALL ON FUNCTION public.radar_archive_opportunity(uuid[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.radar_accept_opportunity(uuid[])  TO authenticated;
GRANT EXECUTE ON FUNCTION public.radar_archive_opportunity(uuid[]) TO authenticated;
