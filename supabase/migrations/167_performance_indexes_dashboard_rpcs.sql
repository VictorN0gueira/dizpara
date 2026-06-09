-- Migration 167: Índices críticos para performance em escala + RPCs de agregação do Dashboard
--
-- Problema: 4 queries sem índice adequado causam seq scan quando orgs crescem.
-- Dashboard: 2 queries puxam até 10k rows e processam em JS — substituídas por RPCs.

-- ══════════════════════════════════════════════════════════════════════════════
-- 1. GIN INDEX EM leads.tags — query mais frequente sem índice
-- ══════════════════════════════════════════════════════════════════════════════
-- Sem GIN, todo filtro por tag (triggers, smart lists, pipeline) faz seq scan.
-- Uma org com 50k leads e filtro por tag 'vip' = 50k rows vs ~500 rows com GIN.
CREATE INDEX IF NOT EXISTS idx_leads_tags
  ON public.leads USING GIN(tags);

-- ══════════════════════════════════════════════════════════════════════════════
-- 2. INDEX EM campaigns.whatsapp_instance_id (parcial, campanhas ativas)
-- ══════════════════════════════════════════════════════════════════════════════
-- RPC get_instance_sent_today() filtra por whatsapp_instance_id + status.
-- Sem índice, executa a cada batch de envio (a cada 1-10 minutos).
CREATE INDEX IF NOT EXISTS idx_campaigns_whatsapp_instance_id
  ON public.campaigns(whatsapp_instance_id)
  WHERE status IN ('enviando', 'pausada', 'concluida');

-- ══════════════════════════════════════════════════════════════════════════════
-- 3. INDEX COMPOSTO EM triggers — lookup de evento
-- ══════════════════════════════════════════════════════════════════════════════
-- trigger-processor busca: WHERE org_id = ? AND event_type = ? AND enabled = true
-- Índice atual (org_id, enabled) não cobre event_type.
-- Org com 100+ triggers: full scan a cada evento de lead.
CREATE INDEX IF NOT EXISTS idx_triggers_event_lookup
  ON public.triggers(org_id, event_type, enabled, paused_by_admin);

-- ══════════════════════════════════════════════════════════════════════════════
-- 4. INDEX EM campaign_recipients — busca de steps nulos (sequências)
-- ══════════════════════════════════════════════════════════════════════════════
-- advance-sequence busca: WHERE campaign_id = ? AND step_id IS NULL
-- Sequências com 10k+ recipients sem este índice = full scan por campanha.
CREATE INDEX IF NOT EXISTS idx_campaign_recipients_step_null
  ON public.campaign_recipients(campaign_id, step_id)
  WHERE step_id IS NULL;

-- ══════════════════════════════════════════════════════════════════════════════
-- 5. RPC get_leads_by_day_30 — substitui query de 10k rows no Dashboard
-- ══════════════════════════════════════════════════════════════════════════════
-- Antes: SELECT id, created_at FROM leads LIMIT 10000 → processar no JS.
-- Depois: agregação no banco, retorna 30 rows. 10-20x mais rápido.
CREATE OR REPLACE FUNCTION public.get_leads_by_day_30()
RETURNS TABLE(date text, leads bigint)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    to_char(created_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM') AS date,
    count(*) AS leads
  FROM public.leads
  WHERE org_id = public.my_org_id()
    AND created_at >= now() - interval '30 days'
  GROUP BY to_char(created_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM'),
           date_trunc('day', created_at AT TIME ZONE 'America/Sao_Paulo')
  ORDER BY date_trunc('day', created_at AT TIME ZONE 'America/Sao_Paulo');
$$;

REVOKE ALL ON FUNCTION public.get_leads_by_day_30() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_leads_by_day_30() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_leads_by_day_30() TO authenticated;

-- ══════════════════════════════════════════════════════════════════════════════
-- 6. RPC get_leads_by_state_30 — substitui query de 10k rows no Dashboard
-- ══════════════════════════════════════════════════════════════════════════════
-- Antes: SELECT state FROM leads LIMIT 10000 → agrupar no JS.
-- Depois: GROUP BY no banco, retorna 10 rows.
CREATE OR REPLACE FUNCTION public.get_leads_by_state_30()
RETURNS TABLE(state text, count bigint)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    state,
    count(*) AS count
  FROM public.leads
  WHERE org_id = public.my_org_id()
    AND state IS NOT NULL
  GROUP BY state
  ORDER BY count DESC
  LIMIT 10;
$$;

REVOKE ALL ON FUNCTION public.get_leads_by_state_30() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_leads_by_state_30() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_leads_by_state_30() TO authenticated;
