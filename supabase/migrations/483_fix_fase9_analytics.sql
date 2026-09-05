-- Migration 483 — Fase 9 da mega-auditoria "de cabo a rabo" (2026-09-05):
-- Dashboard/Analytics.
--
-- ── 1) MÉDIO: 6 RPCs de Dashboard/Analytics com EXECUTE aberto pra
--    anon/PUBLIC — mesmo padrão sistêmico documentado no CLAUDE.md ─────────
--
-- Nenhuma é explorável hoje (todas derivam org_id de auth.uid()/my_org_id(),
-- que é NULL pra chamada anon — zero linhas ou exceção explícita), mas é o
-- mesmo risco latente já fechado hoje pra outras funções em fases
-- anteriores: qualquer regressão futura em my_org_id()/auth.uid() vira leak
-- cross-org imediato, e hoje qualquer cliente com a anon key já consegue
-- disparar essas queries de agregação sem autenticação nenhuma.
--
-- get_analytics_kpis: a sobrecarga de 3 parâmetros foi corretamente fechada
-- na migration 173, mas a migration 180 criou uma sobrecarga NOVA de 5
-- parâmetros (Postgres trata mudança de assinatura como função distinta)
-- sem nenhum GRANT/REVOKE próprio — herdou os privilégios padrão do schema.
-- update_org_business_segment nunca teve REVOKE nenhum desde que foi criada.

REVOKE ALL ON FUNCTION public.campaign_stats() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_analytics_kpis(timestamptz, timestamptz, uuid, timestamptz, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_analytics_leads_over_time(timestamptz, timestamptz, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_instance_campaign_stats(timestamptz, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_ai_quota() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_org_business_segment(text) FROM PUBLIC, anon;

-- ── 2) MÉDIO: get_leads_by_state_30() não filtra por 30 dias, apesar do
--    nome e do rótulo na UI ("Leads capturados por estado — últimos 30
--    dias") — retorna o top-10 histórico de TODOS os tempos, diferente da
--    função irmã get_leads_by_day_30 (que já filtra corretamente). O rótulo
--    da UI promete um recorte que a função nunca entregou.

CREATE OR REPLACE FUNCTION public.get_leads_by_state_30()
RETURNS TABLE(state text, count bigint)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT
    state,
    count(*) AS count
  FROM public.leads
  WHERE org_id = public.my_org_id()
    AND state IS NOT NULL
    AND created_at >= now() - interval '30 days'
  GROUP BY state
  ORDER BY count DESC
  LIMIT 10;
$function$;
