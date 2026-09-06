# Painel Admin de Monitores do Radar + Reorganização do Menu Admin

**Contexto:** ao revisar o custo de Places API no painel `/admin/sistema` (já corrigido nesta sessão — gráficos de barra e tooltip interativo), o usuário lembrou que o log de custo (`places_api_usage_log`) nunca atribuiu a origem da busca — não dá pra saber hoje quanto do custo de uma org veio de monitores automatizados do Radar vs. buscas manuais, nem o custo de cada monitor individual. Pediu uma tela completa: todos os monitores de todas as orgs, status (ativo/pausado), última execução, custo, com paginação e organização, "de um layout bonito simulando tipo um monitor mesmo". Durante a mesma conversa, pediu também pra reorganizar o menu lateral do admin em submenus (hoje é uma lista única de 7 itens), pra não ficar cada vez mais longo a cada página nova.

Layout escolhido (comparação visual, 3 opções): **híbrido** — cards de resumo no topo (total de monitores, ativos, custo do período, orgs usando Radar) + tabela completa ordenável/filtrável/paginada abaixo, com indicador de status discreto por linha.

## Parte 1 — Atribuição de custo por monitor

### Schema

```sql
ALTER TABLE public.places_api_usage_log
  ADD COLUMN radar_monitor_id uuid REFERENCES public.radar_monitors(id) ON DELETE SET NULL;

CREATE INDEX idx_places_api_usage_log_radar_monitor
  ON public.places_api_usage_log (radar_monitor_id) WHERE radar_monitor_id IS NOT NULL;
```

Nullable — buscas manuais (fora do Radar) continuam com `radar_monitor_id = NULL`, sem mudança de comportamento pra elas.

### `collect-leads/index.ts`

`logPlacesApiUsage()` ganha um parâmetro novo `radarMonitorId: string | null`, propagado nos 4 pontos de chamada (linhas ~421, 440, 473, 540) a partir de `body.radar_monitor_id` (já existe no payload, já validado como pertencente à org correta — nenhuma validação nova necessária, só passar o valor adiante):

```ts
async function logPlacesApiUsage(
  svcClient: any, orgId: string, queryText: string, locationText: string | undefined,
  matchType: MatchType, similarityScore: number | null,
  radarMonitorId: string | null,   // novo
): Promise<void> {
  try {
    const { error } = await svcClient.from('places_api_usage_log').insert({
      org_id: orgId, query_text: queryText, location_text: locationText ?? null,
      match_type: matchType, similarity_score: similarityScore,
      cost_usd: PLACES_TEXT_SEARCH_COST_USD,
      radar_monitor_id: radarMonitorId,   // novo
    })
    // ...resto inalterado
```

**Limitação conhecida (documentar, não corrigir):** linhas já existentes em `places_api_usage_log` (buscas feitas antes desta mudança) não têm como ser atribuídas retroativamente a um monitor — ficam com `radar_monitor_id = NULL` mesmo se originalmente vieram do Radar. O custo histórico agregado no painel principal continua correto; só o novo detalhamento por monitor começa a contar a partir do deploy desta mudança.

## Parte 2 — RPC de overview

```sql
CREATE OR REPLACE FUNCTION public.admin_radar_monitors_overview(
  p_page int DEFAULT 1, p_page_size int DEFAULT 25, p_days int DEFAULT 30
)
RETURNS TABLE(
  monitor_id uuid, org_id uuid, org_name text,
  query text, location text, active boolean,
  last_scan_at timestamptz, next_scan_at timestamptz, scan_interval_days int,
  cost_usd numeric, total_count bigint
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT m.id, m.org_id, o.name, m.query, m.location, m.active,
         m.last_scan_at, m.next_scan_at, m.scan_interval_days,
         COALESCE(SUM(l.cost_usd) FILTER (WHERE l.match_type = 'miss' AND l.created_at > now() - (p_days || ' days')::interval), 0),
         count(*) OVER ()
  FROM public.radar_monitors m
  JOIN public.organizations o ON o.id = m.org_id
  LEFT JOIN public.places_api_usage_log l ON l.radar_monitor_id = m.id
  GROUP BY m.id, o.name
  ORDER BY m.active DESC, m.last_scan_at DESC NULLS LAST
  OFFSET (p_page - 1) * p_page_size LIMIT p_page_size;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_radar_monitors_overview(int, int, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_radar_monitors_overview(int, int, int) TO authenticated;
```

`count(*) OVER ()` devolve o total de linhas (antes da paginação) na própria consulta, pro frontend calcular o número de páginas sem uma segunda query. Custo em janela de 30 dias, mesma convenção do resto do painel `/admin/sistema` — mantém consistência, e evita confundir "custo do período" com "custo desde a criação do monitor".

Cards de resumo (total de monitores, ativos, custo do período, orgs distintas) — RPC separada e simples, sem paginação:

```sql
CREATE OR REPLACE FUNCTION public.admin_radar_summary(p_days int DEFAULT 30)
RETURNS TABLE(total_monitors bigint, active_monitors bigint, total_cost_usd numeric, distinct_orgs bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT
    (SELECT count(*) FROM public.radar_monitors),
    (SELECT count(*) FROM public.radar_monitors WHERE active),
    (SELECT COALESCE(SUM(cost_usd), 0) FROM public.places_api_usage_log
       WHERE radar_monitor_id IS NOT NULL AND match_type = 'miss' AND created_at > now() - (p_days || ' days')::interval),
    (SELECT count(DISTINCT org_id) FROM public.radar_monitors WHERE active);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_radar_summary(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_radar_summary(int) TO authenticated;
```

## Parte 3 — Página `/admin/radar`

Novo arquivo `src/features/admin/AdminRadar.tsx`, seguindo o padrão exato de `AdminBlog.tsx`/`AdminCampaigns.tsx`: lazy import em `App.tsx`, rota `/admin/radar` envolta em `<RequireAdmin>`.

- 4 cards de resumo no topo (via `admin_radar_summary`), mesmo estilo visual dos cards já usados em `/admin/sistema`.
- Tabela abaixo (via `admin_radar_monitors_overview`, paginada — página atual em estado local, `useQuery` com `queryKey: ['admin-radar-monitors', page]`): colunas Org | Monitor (query · location) | Status (bolinha verde=ativo/cinza=pausado) | Última execução (relativo, "há Xh"/"pausado") | Próxima execução | Custo (30d). Ordenação por clique no cabeçalho da coluna Custo e Última execução (client-side na página atual, sem RPC nova). Busca por texto (org ou query) filtra client-side dentro da página carregada — se o volume crescer muito, um filtro server-side fica pra uma iteração futura, não bloqueia esta entrega.
- Paginação simples (anterior/próxima + número de página), usando o `total_count` devolvido pela RPC.
- Sem ação de escrita nesta tela (somente leitura) — pausar/editar um monitor continua sendo feito pelo próprio usuário em `/radar`, não pelo admin.

## Parte 4 — Reorganização do menu admin

`src/shared/components/layout/Sidebar.tsx`: hoje `adminGroup` é um único `NavGroup` com 7 itens. Divide em 4 grupos, todos `accent: 'purple'`, inseridos no array `groups` quando `isPlatformAdmin`:

```ts
const adminGroups: NavGroup[] = [
  { label: 'Visão Geral', accent: 'purple', items: [
    { label: 'Visão Geral', href: '/admin/dashboard', icon: Crown },
  ]},
  { label: 'Gestão', accent: 'purple', items: [
    { label: 'Organizações', href: '/admin/orgs', icon: Buildings },
    { label: 'Usuários', href: '/admin/users', icon: UsersThree },
  ]},
  { label: 'Sistema', accent: 'purple', items: [
    { label: 'Sistema', href: '/admin/sistema', icon: Pulse },
    { label: 'Auditoria', href: '/admin/audit', icon: ListChecks },
    { label: 'Radar', href: '/admin/radar', icon: Broadcast },  // mesmo ícone já usado pelo link /radar do usuário comum (linha 66 deste arquivo) — consistência, e evita supor um ícone "Radar" que pode não existir em @phosphor-icons/react
  ]},
  { label: 'Conteúdo', accent: 'purple', items: [
    { label: 'Campanhas', href: '/admin/campanhas', icon: Megaphone },
    { label: 'Blog', href: '/admin/blog', icon: Newspaper },
  ]},
]
const groups = isPlatformAdmin ? [...filteredNavGroups, ...adminGroups] : filteredNavGroups
```

Cada grupo usa a MESMA infraestrutura de colapso (`collapsedGroups`/`toggleGroup`) que já existe e já funciona pros grupos do usuário comum (PROSPECÇÃO, CAMPANHAS, SISTEMA) — nenhuma mudança de mecanismo, só de dados. O separador visual entre grupos admin (`pt-2 mt-2 border-t border-purple-500/20`, hoje aplicado uma vez no único grupo) precisa continuar aparecendo só antes do PRIMEIRO grupo admin, não entre cada um dos 4 — pequeno ajuste condicional (`groupIndex === firstAdminGroupIndex`) pra não repetir a borda roxa 4 vezes.

## Testes

1. Dry-run da migration (nova coluna + índice + 2 RPCs) em `BEGIN;`/`ROLLBACK;`.
2. Confirmar ao vivo, via `has_function_privilege`, que as 2 novas RPCs não ficam executáveis por `anon`/`authenticated` fora do gate `is_platform_admin()` (mesma disciplina de todo o projeto).
3. `deno check`/`deno test` no `collect-leads/index.ts` após adicionar o parâmetro novo (comparar baseline via `git stash`).
4. `pnpm build` limpo.
5. Verificação ao vivo, logado como admin: criar um cenário real (org de teste, "Varrer agora" num monitor) e confirmar que a linha nova em `places_api_usage_log` já vem com `radar_monitor_id` preenchido, e que ela aparece corretamente atribuída ao monitor certo na tela `/admin/radar`.
6. Confirmar visualmente que os 4 grupos do menu admin colapsam/expandem independentemente e persistem a preferência (mesma persistência em `localStorage` que já existe).
