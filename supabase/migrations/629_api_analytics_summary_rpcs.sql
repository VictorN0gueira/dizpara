-- Migration 629: RPCs `api_*` parametrizadas por `p_org_id`, criadas durante a
-- implementação da Task 2 do plano de housekeeping de métricas do dashboard
-- (2026-10-23) -- rota `GET /v1/analytics/summary`.
--
-- ACHADO CRÍTICO, não previsto no plano original: as 4 RPCs que o Dashboard já
-- usa (`campaign_stats()`, `get_leads_by_day_30()`, `get_leads_by_state_30()`,
-- `lead_score_stats()`) são TODAS niládicas (zero parâmetros) e resolvem a
-- organização via `public.my_org_id()` = `SELECT org_id FROM public.profiles
-- WHERE id = auth.uid()` -- dependem do `auth.uid()` da SESSÃO do usuário
-- autenticado (JWT com `sub`).
--
-- O gateway da API pública (`api-v1/index.ts`) chama TODO handler com um
-- ÚNICO cliente `service_role` compartilhado (`createClient` com a service
-- role key, sem JWT de usuário nenhum -- confirmado lendo `api-v1/index.ts` e
-- `gateway.ts`). `auth.uid()` é SEMPRE NULL nesse contexto, logo
-- `my_org_id()` também é NULL, e as 4 RPCs acima filtrariam por
-- `org_id = NULL` -- zero linhas, SILENCIOSAMENTE, pra QUALQUER organização
-- que chamasse `GET /analytics/summary`. A rota pareceria funcionar (200, sem
-- erro) mas devolveria zeros pra todo cliente, sempre.
--
-- É exatamente o motivo de toda OUTRA RPC chamada por este gateway já
-- receber `p_org_id`/`p_actor_id` EXPLÍCITOS em vez de depender de
-- `my_org_id()`/`auth.uid()` -- ver `api_campaign_pause`/`api_campaign_resume`/
-- `api_campaign_restart` (migration 573), `api_campaign_recipient_stats`
-- (573), `api_webhook_list`/`api_webhook_create`/etc. (572+), `api_delete_tag`
-- (574), `update_lead_score_atomic`/`append_lead_note_atomic`,
-- `api_merge_lead_custom_fields` (582), `api_create_campaign` (624) -- todas
-- parametrizadas. As 4 RPCs do Dashboard são as únicas "esquecidas" desse
-- padrão porque foram escritas antes da API pública existir, só para uso
-- direto da tela (sessão `authenticated`, com `auth.uid()` disponível).
--
-- Fix: 4 RPCs NOVAS, independentes das originais (a tela/Dashboard.tsx
-- continua usando as niládicas -- nada muda pra ela), com a MESMA lógica de
-- agregação, só que parametrizada por `p_org_id` em vez de `my_org_id()`.
-- SECURITY DEFINER, `service_role`-ONLY (nunca `authenticated`/`anon`/
-- `PUBLIC` -- um `p_org_id` aberto pra qualquer usuário autenticado seria
-- vazamento cross-tenant: qualquer membro logado poderia ler as métricas de
-- QUALQUER outra organização só passando o UUID dela). REVOKE+GRANT
-- explícitos na MESMA transação da criação (CLAUDE.md: função nova nasce com
-- EXECUTE aberto pra PUBLIC/anon/authenticated via ALTER DEFAULT PRIVILEGES
-- do schema `public` -- nunca depender do padrão).
--
-- Mesma lógica EXATA das 4 RPCs originais (copiada das definições vivas:
-- 107_campaign_stats_rpc.sql, 167_performance_indexes_dashboard_rpcs.sql,
-- 483_fix_fase9_analytics.sql -- versão corrente de get_leads_by_state_30,
-- que já filtra por 30 dias -- e 030_lead_scoring.sql), só trocando
-- `WHERE org_id = public.my_org_id()` por `WHERE org_id = p_org_id`. Nenhuma
-- regra de negócio nova (ex.: filtro de LGPD/Radar) foi adicionada aqui --
-- mantém paridade exata com os números que o Dashboard já mostra; se as RPCs
-- originais tiverem lacunas (ex.: não excluir lead anonimizado), não é esta
-- migration que resolve, é fora do escopo da Task 2.
--
-- NÃO testado via dry-run SSH (sem acesso a SSH neste ambiente de execução) --
-- precisa do dry-run BEGIN/ROLLBACK via supabase_admin (runbook do CLAUDE.md)
-- antes de aplicar em produção.

CREATE OR REPLACE FUNCTION public.api_campaign_stats(p_org_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'total',          COUNT(*),
    'concluidas',     COUNT(*) FILTER (WHERE status = 'concluida'),
    'totalEnviados',  COALESCE(SUM(sent_count), 0),
    'totalFailed',    COALESCE(SUM(failed_count), 0)
  )
  FROM public.campaigns
  WHERE org_id = p_org_id;
$$;

REVOKE ALL ON FUNCTION public.api_campaign_stats(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_campaign_stats(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.api_leads_by_day_30(p_org_id uuid)
RETURNS TABLE(date text, leads bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    to_char(created_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM') AS date,
    count(*) AS leads
  FROM public.leads
  WHERE org_id = p_org_id
    AND created_at >= now() - interval '30 days'
  GROUP BY to_char(created_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM'),
           date_trunc('day', created_at AT TIME ZONE 'America/Sao_Paulo')
  ORDER BY date_trunc('day', created_at AT TIME ZONE 'America/Sao_Paulo');
$$;

REVOKE ALL ON FUNCTION public.api_leads_by_day_30(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_leads_by_day_30(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.api_leads_by_state_30(p_org_id uuid)
RETURNS TABLE(state text, count bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    state,
    count(*) AS count
  FROM public.leads
  WHERE org_id = p_org_id
    AND state IS NOT NULL
    AND created_at >= now() - interval '30 days'
  GROUP BY state
  ORDER BY count DESC
  LIMIT 10;
$$;

REVOKE ALL ON FUNCTION public.api_leads_by_state_30(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_leads_by_state_30(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.api_lead_score_stats(p_org_id uuid)
RETURNS json
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT json_build_object(
    'total', count(lead_score),
    'avg',   coalesce(round(avg(lead_score)), 0),
    'hot',   count(*) filter (where lead_score >= 71),
    'warm',  count(*) filter (where lead_score >= 41 and lead_score <= 70),
    'cold',  count(*) filter (where lead_score is not null and lead_score < 41)
  )
  FROM public.leads
  WHERE org_id = p_org_id;
$$;

REVOKE ALL ON FUNCTION public.api_lead_score_stats(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_lead_score_stats(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
