-- Migration 630: filtra LGPD/Radar em 3 das 4 RPCs `api_*` de analytics
-- (migration 629, `GET /analytics/summary`) — achado Important (load-bearing)
-- da revisão final da branch do plano de housekeeping de métricas do
-- dashboard (2026-10-23).
--
-- NÃO editamos a migration 629 (já aplicada em produção -- CLAUDE.md/
-- convenção deste projeto: migration aplicada é histórico imutável, correção
-- vem numa migration nova por cima, nunca reescrevendo o arquivo antigo).
--
-- CAUSA RAIZ: `api_leads_by_day_30(p_org_id)`, `api_leads_by_state_30(p_org_id)`
-- e `api_lead_score_stats(p_org_id)` leem `public.leads` filtrando só por
-- `org_id = p_org_id` (e, as duas primeiras, pela janela de 30 dias) -- nenhuma
-- aplica as duas regras de visibilidade de lead já estabelecidas no resto da
-- API pública:
--   • LGPD: CLAUDE.md é explícito -- "toda leitura nova sobre `leads` precisa
--     filtrar `lgpd_erased_at IS NULL` explicitamente" (lead anonimizado não é
--     lead apagado, mas não deveria aparecer em métrica nova nenhuma).
--   • Radar: `RADAR_VISIBLE_FILTER` (`_shared/api/routes/pipeline.ts:33`,
--     reusado por `leads-db.ts`) e `RADAR_GUARD`/`pipeline.ts:100`
--     (`/pipeline/summary`) já excluem lead em triagem do Radar
--     (`radar_status = 'pendente'`) ou recusado (`'arquivado'`) de toda
--     contagem/listagem pública -- não é lead da carteira ainda.
--
-- Confirmado por leitura, não suposição, que NENHUMA das 3 já tinha qualquer
-- um dos dois filtros -- nem a migration 629 (que copiou as 4 RPCs originais
-- quase byte a byte) nem a origem de `api_leads_by_state_30`
-- (`get_leads_by_state_30`, reescrita na migration 483 só pra corrigir a
-- janela de 30 dias -- o comentário da 483 trata exclusivamente desse ponto,
-- sem tocar em LGPD/Radar). `api_campaign_stats` fica DE FORA desta migration:
-- lê `public.campaigns`, não `public.leads` -- as duas regras não se aplicam.
--
-- Por que isso importa pra uma rota NOVA mesmo copiando lógica "igual ao
-- Dashboard": a Dashboard usa as RPCs niladicas antigas (`get_leads_by_day_30`,
-- `get_leads_by_state_30`, `lead_score_stats`), que TAMBÉM têm essa lacuna --
-- só que são pré-existentes e fora do escopo deste plano (ver nota em
-- `src/features/api/lib/reference/analytics.ts`, atualizada nesta mesma
-- revisão pra não prometer paridade exata com o Dashboard). A API pública,
-- porém, é uma rota NOVA sendo escrita agora, e toda leitura nova sobre leads
-- segue a regra do CLAUDE.md desde o primeiro dia -- não herda a lacuna do
-- código legado só porque a lógica de agregação foi copiada dele.
--
-- FIX: `CREATE OR REPLACE FUNCTION` das 3, com a MESMA assinatura (preserva
-- ACL -- CLAUDE.md: mudar assinatura cria sobrecarga nova e aberta por
-- padrão), lendo a definição VIVA via `pg_get_functiondef` (confirmado ao vivo
-- por SSH como `supabase_admin` antes de escrever este arquivo -- as 3
-- batiam, char a char, com o corpo da migration 629) e só ACRESCENTANDO
-- `AND lgpd_erased_at IS NULL` e `AND (radar_status IS NULL OR radar_status =
-- 'aceito')` ao WHERE de cada uma. REVOKE+GRANT repetidos na mesma transação
-- (mesma disciplina de toda migration deste projeto -- nunca depender do
-- ACL sobreviver a um `CREATE OR REPLACE`, mesmo com assinatura idêntica).
--
-- NOTA HISTÓRICA sobre a migration 629: o comentário no topo daquele arquivo
-- (linhas 53-55) afirma "NÃO testado via dry-run SSH... precisa do dry-run
-- antes de aplicar em produção". Isso ficou desatualizado no mesmo dia: a
-- Task 2 do plano (ver `.superpowers/sdd/2026-10-23-dashboard-metrics-
-- housekeeping-plan/task-2-report.md`) recebeu credenciais SSH, rodou o
-- dry-run `BEGIN`/`ROLLBACK` como `supabase_admin`, aplicou de verdade e
-- confirmou ao vivo `has_function_privilege` = false para
-- anon/authenticated/PUBLIC e true só para service_role nas 4 funções
-- (owner `supabase_admin` nas 4) -- tudo em 2026-10-23, antes desta migration
-- 630. Como a 629 já está aplicada, não reescrevemos o comentário dela; este
-- bloco é o registro histórico de que a afirmação "não testado" não reflete
-- mais a realidade.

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
    AND lgpd_erased_at IS NULL
    AND (radar_status IS NULL OR radar_status = 'aceito')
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
    AND lgpd_erased_at IS NULL
    AND (radar_status IS NULL OR radar_status = 'aceito')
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
  WHERE org_id = p_org_id
    AND lgpd_erased_at IS NULL
    AND (radar_status IS NULL OR radar_status = 'aceito');
$$;

REVOKE ALL ON FUNCTION public.api_lead_score_stats(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_lead_score_stats(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
