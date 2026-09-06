# Painel Admin de Monitores do Radar + Reorganização do Menu Admin — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Atribuir o custo de Places API de cada busca à sua origem (monitor do Radar específico, ou busca manual), expor isso numa tela nova `/admin/radar` (resumo + tabela paginada de todos os monitores de todas as orgs) e reorganizar o menu lateral do admin em 4 submenus colapsáveis.

**Architecture:** Uma coluna nova em `places_api_usage_log` guarda o `radar_monitor_id` de origem (nullable — buscas manuais continuam NULL). Duas RPCs novas, gated por `is_platform_admin()`, alimentam a tela nova. O menu admin, hoje um único `NavGroup` flat com 7 itens, vira 4 `NavGroup`s reaproveitando a MESMA infraestrutura de colapso que já existe pros grupos do usuário comum.

**Tech Stack:** PostgreSQL (Supabase self-hosted), Deno Edge Functions, React 18 + TanStack Query, React Router.

**Spec:** `docs/superpowers/specs/2026-09-06-admin-radar-panel-design.md` — leia antes de começar.

**IMPORTANTE — execução:** todas as tarefas de banco/deploy tocam produção real e dependem de credenciais/contexto já estabelecidos na sessão que criou este plano (SSH, scripts Python com paramiko). Recomendado: execução pelo CONTROLLER, sem subagentes, pelas mesmas razões do plano irmão (`2026-09-06-radar-capacidade-justica.md`). As Tarefas 5, 6 e 7 (aplicar migration, deploy de backend e frontend) EXIGEM confirmação explícita do usuário antes de executar.

**Achado de auto-revisão (documentado aqui pra não se perder):** a spec original propunha nomear os 4 grupos admin "Visão Geral", "Gestão", "Sistema", "Conteúdo". Ao escrever este plano, conferi o arquivo real (`Sidebar.tsx`) e descobri que os grupos do usuário comum JÁ usam os labels "Visão Geral" (linha 57) e "Sistema" (linha 84) — como cada grupo usa `key={group.label}` no React E `collapsedGroups.has(group.label)` pro estado de colapso (uma `Set<string>` global, não por-seção), reusar esses nomes faria o admin "Sistema" colapsar/expandir JUNTO com o "Sistema" do usuário comum (mesma chave). Este plano usa nomes sem colisão: **"Admin"** (só Dashboard, no lugar de "Visão Geral") e **"Operação"** (Sistema/Auditoria/Radar, no lugar de "Sistema"). "Gestão" e "Conteúdo" não colidem, mantidos como na spec.

---

### Task 1: Migration 495 — coluna de atribuição + 2 RPCs de overview

**Files:**
- Create: `supabase/migrations/495_admin_radar_panel.sql`

- [ ] **Step 1: Confirmar o próximo número de migration livre antes de escrever o arquivo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
ls supabase/migrations | grep -oE '^[0-9]+' | sort -n | tail -3
```

Se `494` já tiver sido aplicado (plano irmão concluído), use `495` como já planejado. Se por algum motivo `494` ainda não existir como arquivo mas outro número já tiver sido usado por trabalho concorrente, ajuste o nome do arquivo criado neste Step pra o próximo número livre e mantenha esse mesmo número em todos os steps seguintes deste plano (dry-run, apply, docs).

- [ ] **Step 2: Escrever a migration completa**

```sql
-- Migration 495: atribuição de custo de Places API por monitor do Radar +
-- 2 RPCs de overview pro painel /admin/radar.
--
-- Ver docs/superpowers/specs/2026-09-06-admin-radar-panel-design.md pro
-- raciocínio completo.

ALTER TABLE public.places_api_usage_log
  ADD COLUMN radar_monitor_id uuid REFERENCES public.radar_monitors(id) ON DELETE SET NULL;

CREATE INDEX idx_places_api_usage_log_radar_monitor
  ON public.places_api_usage_log (radar_monitor_id) WHERE radar_monitor_id IS NOT NULL;

-- Tabela paginada: todos os monitores de todas as orgs, com custo de
-- Places API atribuído (janela de p_days, mesma convenção de
-- admin_places_api_usage) e total_count via window function (evita 2ª
-- query no frontend só pra saber o nº de páginas).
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
         COALESCE(SUM(l.cost_usd) FILTER (
           WHERE l.match_type = 'miss' AND l.created_at > now() - (p_days || ' days')::interval
         ), 0),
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

-- Cards de resumo (sem paginação).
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
       WHERE radar_monitor_id IS NOT NULL AND match_type = 'miss'
         AND created_at > now() - (p_days || ' days')::interval),
    (SELECT count(DISTINCT org_id) FROM public.radar_monitors WHERE active);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_radar_summary(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_radar_summary(int) TO authenticated;
```

- [ ] **Step 3: Dry-run em produção via SSH (BEGIN/ROLLBACK)**

Mesmo padrão de base64-chunked + `docker cp` + `psql -f` dentro de wrapper `BEGIN;`/`ROLLBACK;` já usado nesta sessão pras migrations 491-493. Dentro do mesmo wrapper, testar as 2 RPCs com a org de teste logada como admin (usar `SET LOCAL role` não é necessário — `is_platform_admin()` já é checado dentro da função via `auth.uid()`; pra testar via `psql` direto como `supabase_admin`, simplesmente confirmar que a função foi criada sem erro de sintaxe é suficiente neste dry-run — o teste funcional real de `is_platform_admin()` acontece no Step do Task 5, ao vivo pela UI).

Verificar no output: `ALTER TABLE`, `CREATE INDEX`, `CREATE FUNCTION` (x2), `REVOKE`/`GRANT` (x4) sem erro.

- [ ] **Step 4: Parar aqui — pedir confirmação explícita do usuário antes de aplicar de verdade**

- [ ] **Step 5: Aplicar de verdade (só após confirmação) + verificar grants ao vivo**

```sql
SELECT has_function_privilege('anon', 'public.admin_radar_monitors_overview(int,int,int)', 'EXECUTE') AS anon_ok,
       has_function_privilege('authenticated', 'public.admin_radar_monitors_overview(int,int,int)', 'EXECUTE') AS auth_gated_by_rls,
       has_function_privilege('public', 'public.admin_radar_monitors_overview(int,int,int)', 'EXECUTE') AS public_ok;
-- esperado: f | t | f  (authenticated tem EXECUTE no Postgres, mas a
-- função levanta exceção internamente se is_platform_admin() for falso —
-- mesmo padrão de admin_places_api_usage, migration 433)

SELECT has_function_privilege('anon', 'public.admin_radar_summary(int)', 'EXECUTE') AS anon_ok,
       has_function_privilege('public', 'public.admin_radar_summary(int)', 'EXECUTE') AS public_ok;
-- esperado: f | f
```

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/495_admin_radar_panel.sql
git commit -m "feat(admin): atribui custo de Places API por monitor do Radar + RPCs de overview"
git push origin main
```

---

### Task 2: `collect-leads/index.ts` — propagar `radar_monitor_id` até o log de custo

**Files:**
- Modify: `supabase/functions/collect-leads/index.ts:364-386` (`logPlacesApiUsage`)
- Modify: `supabase/functions/collect-leads/index.ts:388-542` (`getPlacesWithCache`, os 4 call-sites internos)
- Modify: `supabase/functions/collect-leads/index.ts:1046-1049` (call-site externo)

- [ ] **Step 1: Adicionar o parâmetro em `logPlacesApiUsage`**

Trocar (linhas 364-382):

```ts
async function logPlacesApiUsage(
  // deno-lint-ignore no-explicit-any
  svcClient: any,
  orgId: string,
  queryText: string,
  locationText: string | undefined,
  matchType: MatchType,
  similarityScore: number | null,
): Promise<void> {
  try {
    const { error } = await svcClient.from('places_api_usage_log').insert({
      org_id: orgId,
      query_text: queryText,
      location_text: locationText ?? null,
      match_type: matchType,
      similarity_score: similarityScore,
      cost_usd: PLACES_TEXT_SEARCH_COST_USD,
    })
    if (error) console.warn('[collect-leads] usage log write error:', error.message)
```

por:

```ts
async function logPlacesApiUsage(
  // deno-lint-ignore no-explicit-any
  svcClient: any,
  orgId: string,
  queryText: string,
  locationText: string | undefined,
  matchType: MatchType,
  similarityScore: number | null,
  radarMonitorId: string | null,
): Promise<void> {
  try {
    const { error } = await svcClient.from('places_api_usage_log').insert({
      org_id: orgId,
      query_text: queryText,
      location_text: locationText ?? null,
      match_type: matchType,
      similarity_score: similarityScore,
      cost_usd: PLACES_TEXT_SEARCH_COST_USD,
      radar_monitor_id: radarMonitorId,
    })
    if (error) console.warn('[collect-leads] usage log write error:', error.message)
```

(o resto da função, linhas 383-386, não muda)

- [ ] **Step 2: Adicionar o parâmetro em `getPlacesWithCache` e propagar nas 4 chamadas internas**

Trocar a assinatura (linhas 388-395):

```ts
async function getPlacesWithCache(
  searchQuery: string,
  queryText: string,
  locationText: string | undefined,
  orgId: string,
  // deno-lint-ignore no-explicit-any
  svcClient: any,
): Promise<PlaceLookupResult> {
```

por:

```ts
async function getPlacesWithCache(
  searchQuery: string,
  queryText: string,
  locationText: string | undefined,
  orgId: string,
  // deno-lint-ignore no-explicit-any
  svcClient: any,
  radarMonitorId: string | null,
): Promise<PlaceLookupResult> {
```

Trocar as 4 chamadas internas — linha 421:

```ts
      await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'exact', null)
```
por:
```ts
      await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'exact', null, radarMonitorId)
```

linha 440:
```ts
      await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'trigram', trgmRow.similarity_score)
```
por:
```ts
      await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'trigram', trgmRow.similarity_score, radarMonitorId)
```

linha 473:
```ts
        await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'embedding', semRow.similarity_score)
```
por:
```ts
        await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'embedding', semRow.similarity_score, radarMonitorId)
```

linha 540:
```ts
  await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'miss', null)
```
por:
```ts
  await logPlacesApiUsage(svcClient, orgId, queryText, locationText, 'miss', null, radarMonitorId)
```

- [ ] **Step 3: Propagar no call-site externo**

Trocar (linhas 1046-1049):

```ts
      const lookup = await getPlacesWithCache(
        entry.searchQ, entry.queryText, entry.locText,
        profile.org_id, serviceClient,
      )
```

por:

```ts
      const lookup = await getPlacesWithCache(
        entry.searchQ, entry.queryText, entry.locText,
        profile.org_id, serviceClient,
        body.radar_monitor_id ?? null,
      )
```

- [ ] **Step 4: Verificar tipos com `deno check`, comparando contra baseline**

```bash
cd c:\Users\santo\Documents\Github\diz-para\supabase\functions
git stash
deno check --config deno.json collect-leads/index.ts 2>&1 | grep -c "error TS\|TS[0-9]"
```

Anotar o número (baseline). Depois:

```bash
git stash pop
deno check --config deno.json collect-leads/index.ts 2>&1 | grep -c "error TS\|TS[0-9]"
```

Esperado: mesmo número de antes.

- [ ] **Step 5: Rodar a suíte de testes Deno completa**

```bash
cd c:\Users\santo\Documents\Github\diz-para
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions
```

Esperado: `419 passed | 0 failed`.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/collect-leads/index.ts
git commit -m "feat(radar): propaga radar_monitor_id ate o log de custo da Places API"
git push origin main
```

---

### Task 3: Página `/admin/radar`

**Files:**
- Create: `src/features/admin/AdminRadar.tsx`

- [ ] **Step 1: Escrever o componente completo**

```tsx
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Broadcast, CircleNotch, CaretLeft, CaretRight } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { Input } from '@/shared/ui/input'
import { formatBRL } from '@/shared/lib/currency'

const PAGE_SIZE = 25

interface MonitorRow {
  monitor_id: string
  org_id: string
  org_name: string
  query: string
  location: string
  active: boolean
  last_scan_at: string | null
  next_scan_at: string | null
  scan_interval_days: number
  cost_usd: number
  total_count: number
}

interface SummaryRow {
  total_monitors: number
  active_monitors: number
  total_cost_usd: number
  distinct_orgs: number
}

type SortKey = 'cost_usd' | 'last_scan_at'

function formatRelative(iso: string | null): string {
  if (!iso) return '—'
  const diffMs = Date.now() - new Date(iso).getTime()
  const diffH = Math.floor(diffMs / 3_600_000)
  if (diffH < 1) return 'há poucos min'
  if (diffH < 24) return `há ${diffH}h`
  return `há ${Math.floor(diffH / 24)}d`
}

export default function AdminRadar() {
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('last_scan_at')
  const [sortDesc, setSortDesc] = useState(true)

  const { data: summary } = useQuery<SummaryRow>({
    queryKey: ['admin-radar-summary'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_radar_summary' as never, { p_days: 30 } as never)
      if (error) throw error
      const row = Array.isArray(data) ? data[0] : data
      return row as SummaryRow
    },
  })

  const { data: monitorsResult, isLoading } = useQuery<{ rows: MonitorRow[]; totalCount: number }>({
    queryKey: ['admin-radar-monitors', page],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_radar_monitors_overview' as never, {
        p_page: page, p_page_size: PAGE_SIZE, p_days: 30,
      } as never)
      if (error) throw error
      const rows = (data ?? []) as MonitorRow[]
      return { rows, totalCount: rows[0]?.total_count ?? 0 }
    },
    placeholderData: prev => prev,
  })

  const allRows = monitorsResult?.rows ?? []
  const totalCount = monitorsResult?.totalCount ?? 0
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))

  const searchTerm = search.trim().toLowerCase()
  const filteredRows = searchTerm
    ? allRows.filter(r => r.org_name.toLowerCase().includes(searchTerm) || r.query.toLowerCase().includes(searchTerm))
    : allRows

  const sortedRows = [...filteredRows].sort((a, b) => {
    if (sortKey === 'cost_usd') return sortDesc ? b.cost_usd - a.cost_usd : a.cost_usd - b.cost_usd
    const aT = a.last_scan_at ? new Date(a.last_scan_at).getTime() : 0
    const bT = b.last_scan_at ? new Date(b.last_scan_at).getTime() : 0
    return sortDesc ? bT - aT : aT - bT
  })

  function toggleSort(key: SortKey) {
    if (sortKey === key) setSortDesc(d => !d)
    else { setSortKey(key); setSortDesc(true) }
  }

  return (
    <div className="max-w-6xl space-y-5">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-2xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center">
          <Broadcast size={20} weight="fill" className="text-cyan-500" />
        </div>
        <div>
          <h1 className="text-2xl font-bold">Radar</h1>
          <p className="text-sm text-muted-foreground">Monitores de todas as orgs — status, última execução e custo de Places API</p>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Monitores</p>
          <p className="text-xl font-bold tabular-nums">{summary?.total_monitors ?? '—'}</p>
        </div>
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Ativos</p>
          <p className="text-xl font-bold tabular-nums text-green-600">{summary?.active_monitors ?? '—'}</p>
        </div>
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Custo (30d)</p>
          <p className="text-xl font-bold tabular-nums">{summary ? formatBRL(summary.total_cost_usd) : '—'}</p>
        </div>
        <div className="bg-card border rounded-2xl p-3">
          <p className="text-xs text-muted-foreground">Orgs usando Radar</p>
          <p className="text-xl font-bold tabular-nums">{summary?.distinct_orgs ?? '—'}</p>
        </div>
      </div>

      <Input
        value={search}
        onChange={e => setSearch(e.target.value)}
        placeholder="Buscar por org ou termo do monitor..."
        className="max-w-xs"
      />

      <div className="bg-card border rounded-2xl overflow-hidden">
        {isLoading ? (
          <div className="py-10 flex justify-center">
            <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
          </div>
        ) : sortedRows.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">Nenhum monitor encontrado</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="py-1.5 px-3">Organização</th>
                  <th className="py-1.5 px-3">Monitor</th>
                  <th className="py-1.5 px-3">Status</th>
                  <th className="py-1.5 px-3 cursor-pointer select-none" onClick={() => toggleSort('last_scan_at')}>
                    Última execução {sortKey === 'last_scan_at' ? (sortDesc ? '↓' : '↑') : ''}
                  </th>
                  <th className="py-1.5 px-3">Próxima execução</th>
                  <th className="py-1.5 px-3 text-right cursor-pointer select-none" onClick={() => toggleSort('cost_usd')}>
                    Custo (30d) {sortKey === 'cost_usd' ? (sortDesc ? '↓' : '↑') : ''}
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedRows.map(r => (
                  <tr key={r.monitor_id} className="border-b border-border/50">
                    <td className="py-1.5 px-3 truncate max-w-[160px]">{r.org_name}</td>
                    <td className="py-1.5 px-3 truncate max-w-[220px]">{r.query} · {r.location}</td>
                    <td className="py-1.5 px-3">
                      <span className={`inline-block w-2 h-2 rounded-full ${r.active ? 'bg-green-500' : 'bg-muted-foreground/40'}`} title={r.active ? 'Ativo' : 'Pausado'} />
                    </td>
                    <td className="py-1.5 px-3">{r.active ? formatRelative(r.last_scan_at) : 'pausado'}</td>
                    <td className="py-1.5 px-3">{r.active ? formatRelative(r.next_scan_at) : '—'}</td>
                    <td className="py-1.5 px-3 text-right tabular-nums">{formatBRL(r.cost_usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {totalPages > 1 && (
          <div className="px-3 py-3 border-t flex items-center justify-center gap-3">
            <button
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={page === 1}
              className="p-1.5 rounded-md border disabled:opacity-40 hover:bg-muted"
            >
              <CaretLeft size={14} />
            </button>
            <span className="text-[11px] text-muted-foreground">Página {page} de {totalPages}</span>
            <button
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              disabled={page === totalPages}
              className="p-1.5 rounded-md border disabled:opacity-40 hover:bg-muted"
            >
              <CaretRight size={14} />
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
```

- [ ] **Step 2: Verificar tipos com `pnpm build` (não `npx tsc --noEmit -p .` — é no-op silencioso neste projeto, ver CLAUDE.md)**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```

Esperado: build limpo, sem erro de tipo no `AdminRadar.tsx` (ainda vai falhar se a rota/import da Task 4 não existir — só considere este step "passou" depois de completar a Task 4 também; rode de novo ao final da Task 4).

- [ ] **Step 3: Commit**

```bash
git add src/features/admin/AdminRadar.tsx
git commit -m "feat(admin): pagina /admin/radar com resumo e tabela paginada de monitores"
```

(sem push ainda — a rota só funciona de verdade depois da Task 4; push junto no fim dela)

---

### Task 4: Registrar a rota `/admin/radar`

**Files:**
- Modify: `src/app/App.tsx`

- [x] **Step 1: Adicionar o lazy import**

Encontrar a linha (por volta de 175):

```ts
const AdminBlogPage      = lazy(() => import('@/features/admin/AdminBlog'))
```

Adicionar logo abaixo:

```ts
const AdminRadarPage     = lazy(() => import('@/features/admin/AdminRadar'))
```

- [x] **Step 2: Adicionar a rota**

Encontrar a linha (por volta de 308):

```tsx
          <Route path="/admin/blog" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminBlogPage /></RequireAdmin></Suspense>} />
```

Adicionar logo abaixo:

```tsx
          <Route path="/admin/radar" element={<Suspense fallback={<PageLoadingFallback />}><RequireAdmin><AdminRadarPage /></RequireAdmin></Suspense>} />
```

- [x] **Step 3: Build limpo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```

Esperado: 0 erros de tipo.

- [x] **Step 4: Commit**

```bash
git add src/app/App.tsx
git commit -m "feat(admin): registra rota /admin/radar"
```

---

### Task 5: Reorganizar o menu admin em 4 submenus

**Files:**
- Modify: `src/shared/components/layout/Sidebar.tsx:100-112` (adminGroup → adminGroups)
- Modify: `src/shared/components/layout/Sidebar.tsx:185` (spread de múltiplos grupos)
- Modify: `src/shared/components/layout/Sidebar.tsx:250` (borda separadora só no primeiro grupo admin)

**Achado durante a execução (não estava no plano):** havia um SEGUNDO uso do `adminGroup` singular, no `useEffect` de auto-expandir o grupo da rota ativa (`const allGroups = isPlatformAdmin ? [...navGroups, adminGroup] : navGroups`). O plano só mencionava o uso no cálculo de `groups`. Corrigido junto (mesma troca `adminGroup` → `...adminGroups`) — sem isso o build quebraria (identificador inexistente) e, mesmo que compilasse, só o primeiro dos 4 grupos admin seria considerado pro auto-expand.

- [x] **Step 1: Trocar o `adminGroup` único por 4 grupos**

Trocar (linhas 100-112):

```ts
const adminGroup: NavGroup = {
  label: 'Admin',
  accent: 'purple',
  items: [
    { label: 'Visão Geral', href: '/admin/dashboard', icon: Crown },
    { label: 'Organizações', href: '/admin/orgs', icon: Buildings },
    { label: 'Usuários', href: '/admin/users', icon: UsersThree },
    { label: 'Auditoria', href: '/admin/audit', icon: ListChecks },
    { label: 'Sistema', href: '/admin/sistema', icon: Pulse },
    { label: 'Campanhas', href: '/admin/campanhas', icon: Megaphone },
    { label: 'Blog', href: '/admin/blog', icon: Newspaper },
  ],
}
```

por:

```ts
// Dividido em 4 grupos (era 1 grupo flat com 7 itens) — reaproveita a
// MESMA infraestrutura de colapso que os grupos do usuário comum já usam
// (collapsedGroups/toggleGroup, adiante neste arquivo). Nomes escolhidos
// pra NÃO colidir com os labels dos grupos do usuário comum ('Visão
// Geral' linha 57, 'Sistema' linha 84 deste arquivo) — cada grupo usa
// group.label como key do React E como chave da Set de colapso, então
// reusar esses nomes faria o grupo admin colapsar/expandir junto com o
// grupo do usuário comum de mesmo nome.
const adminGroups: NavGroup[] = [
  {
    label: 'Admin',
    accent: 'purple',
    items: [
      { label: 'Visão Geral', href: '/admin/dashboard', icon: Crown },
    ],
  },
  {
    label: 'Gestão',
    accent: 'purple',
    items: [
      { label: 'Organizações', href: '/admin/orgs', icon: Buildings },
      { label: 'Usuários', href: '/admin/users', icon: UsersThree },
    ],
  },
  {
    label: 'Operação',
    accent: 'purple',
    items: [
      { label: 'Sistema', href: '/admin/sistema', icon: Pulse },
      { label: 'Auditoria', href: '/admin/audit', icon: ListChecks },
      { label: 'Radar', href: '/admin/radar', icon: Broadcast },
    ],
  },
  {
    label: 'Conteúdo',
    accent: 'purple',
    items: [
      { label: 'Campanhas', href: '/admin/campanhas', icon: Megaphone },
      { label: 'Blog', href: '/admin/blog', icon: Newspaper },
    ],
  },
]
```

- [x] **Step 2: Atualizar o spread que monta `groups`**

Trocar (linha 185):

```ts
  const groups = isPlatformAdmin ? [...filteredNavGroups, adminGroup] : filteredNavGroups
```

por:

```ts
  const groups = isPlatformAdmin ? [...filteredNavGroups, ...adminGroups] : filteredNavGroups
```

- [x] **Step 3: Corrigir a borda separadora pra aparecer só antes do primeiro grupo admin**

Trocar (linha 250):

```tsx
          <div key={group.label} className={cn(!collapsed && isAdminGrp ? 'pt-2 mt-2 border-t border-purple-500/20' : '')}>
```

por (adicionando a variável `firstAdminIdx` logo antes do `.map()`, e usando ela na condição):

```tsx
        {(() => { const firstAdminIdx = groups.findIndex(g => g.accent === 'purple'); return groups.map((group, groupIndex) => {
          const isAdminGrp = group.accent === 'purple'
          const isGroupCollapsed = !collapsed && collapsedGroups.has(group.label)

          return (
          <div key={group.label} className={cn(!collapsed && isAdminGrp && groupIndex === firstAdminIdx ? 'pt-2 mt-2 border-t border-purple-500/20' : '')}>
```

Isso substitui só a linha de abertura do `.map()` (linha 245: `{groups.map((group, groupIndex) => {`) e a `<div key=...>` (linha 250) — todo o conteúdo interno do `.map()` (linhas 246-380 aproximadamente) continua exatamente igual, só a condição da borda muda de `isAdminGrp` pra `isAdminGrp && groupIndex === firstAdminIdx`. Onde o `.map()` fecha hoje (procurar `})}` correspondente, mais adiante no arquivo, depois do fechamento do `<div>` de cada grupo), fechar também o IIFE novo: trocar `})}` (fechamento original do `.map()`) por `}) })()}`.

- [x] **Step 4: Build limpo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```

Esperado: 0 erros de tipo.

- [x] **Step 5: Commit**

```bash
git add src/shared/components/layout/Sidebar.tsx
git commit -m "feat(admin): reorganiza menu admin em 4 submenus colapsaveis"
git push origin main
```

---

### Task 6: Deploy do backend (migration + `collect-leads`)

**Files:** nenhum arquivo novo — execução do que já foi commitado nas Tasks 1 e 2.

- [x] **Step 1: Parar aqui — pedir confirmação explícita do usuário antes de aplicar/fazer deploy real**

Confirmado via AskUserQuestion: "Sim, aplicar e fazer deploy (Recomendado)".

- [x] **Step 2: Aplicar a migration 495 de verdade (repetir Task 1, Steps 3-5, se ainda não feito) e fazer deploy do `collect-leads` via SSH**

Migration 495 aplicada com sucesso (`ALTER TABLE`, `CREATE INDEX`, `CREATE FUNCTION` x2, `REVOKE`/`GRANT` x4, sem erro). Grants confirmados ao vivo: `admin_radar_monitors_overview` e `admin_radar_summary` ambas `f | t | f` (anon|authenticated|public) — authenticated tem EXECUTE no Postgres mas gated internamente por `is_platform_admin()`, mesmo padrão de `admin_places_api_usage`. Coluna `radar_monitor_id` confirmada presente em `places_api_usage_log`. `collect-leads/index.ts` deployado via SSH (1404 linhas transferidas, backup `.bak_<timestamp>` criado, container reiniciado).

- [x] **Step 3: Boot-health-check**

```bash
curl -s -o /dev/null -w '%{http_code}' http://<IP_DO_CONTAINER>:9000/collect-leads --max-time 10
```

Resultado real: `401` (esperado — nunca `500`).

- [x] **Step 4: Teste funcional real, na org de teste interna (NUNCA org de cliente real)**

Org de teste: `1ebf2337-4e4e-4180-839b-3da2a7218f77` (slug `dizpara-admin`). Testado via Playwright: login como admin, `/radar`, clique real em "Varrer agora" no monitor `4296ef39-6e27-42e3-bd1f-d8c39c1c9be2` ("teste concorrencia radar").

```sql
SELECT id, org_id, query_text, match_type, radar_monitor_id, created_at
FROM places_api_usage_log
WHERE org_id = '1ebf2337-4e4e-4180-839b-3da2a7218f77'
ORDER BY created_at DESC LIMIT 5;
```

Resultado real: as 4 linhas mais recentes (16:47:36-16:47:39) têm `radar_monitor_id` preenchido com o ID do monitor varrido; a linha anterior ao deploy (16:25:07, do teste de concorrência do Plano 1) corretamente ficou com `radar_monitor_id` vazio — confirma que a atribuição retroativa realmente não acontece (comportamento esperado, documentado na spec) e que a propagação nova funciona ponta a ponta. Monitor voltou a `scanning=false` e foi reagendado (`next_scan_at` = 2026-09-13), confirmando que o lock atômico e o resto do fluxo do Radar continuam intactos.

---

### Task 7: Deploy do frontend + verificação ao vivo completa

**Files:** nenhum arquivo novo.

- [x] **Step 1: Parar aqui — pedir confirmação explícita do usuário antes de fazer deploy real do frontend**

Confirmado via AskUserQuestion: "Sim, fazer deploy e verificar (Recomendado)".

- [x] **Step 2: Confirmar que tudo já foi commitado E pushado antes de disparar o deploy**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git status --short
git log --oneline -5
```

Confirmado ao vivo: working tree limpo, `git rev-list HEAD...origin/main --count` = 0 (nada pendente de push).

- [x] **Step 3: Disparar o deploy (só após confirmação)**

```bash
curl -s -X POST "<URL_DO_WEBHOOK_EASYPANEL>"
```

Disparado com sucesso (`200 Deploying...`). Bundle principal mudou de `index-BUSXD5Qp.js` pra `index-YYH0vIL4.js` ~2 min depois (poll a cada 15s).

- [x] **Step 4: Verificar por CONTEÚDO de chunk, não só hash do bundle principal**

Chunk real localizado dentro do bundle principal: `AdminRadar-DWb8eg-k.js`. Confirmado ao vivo que contém as strings literais `"Monitores de todas as orgs"` e `"Orgs usando Radar"` (não apenas o hash do arquivo). Também confirmado no chunk `AppLayout-ov9Px5oU.js` (onde o Sidebar é bundlado): strings `"Gestão"`, `"Admin",accent` e `label:"Radar"` presentes — confirma que a reorganização do menu também foi publicada de verdade.

- [x] **Step 5: Verificação visual final, logado como admin**

Via Playwright: login como admin → sidebar mostra 8 grupos ao todo — os 4 do usuário comum (Visão Geral, Prospecção, Campanhas, Sistema) e os 4 novos do admin (Admin, Gestão, Operação, Conteúdo), sem colisão de nome — → `/admin/radar` carregou com dado real, incluindo o texto "Monitores de todas as orgs" (header da página) e "teste concorrencia radar" (o monitor testado na Task 6) na tabela.

**Achado durante a verificação (investigado, não é regressão):** a primeira passada do teste visual registrou ~10 erros de console `Failed to load resource: 503`. Investigado com um script à parte que captura `page.on('response')` com URL — uma segunda execução, poucos minutos depois, não reproduziu nenhuma falha (`0` requisições com status >= 400), e checagens diretas confirmaram `dizpara.com` respondendo `200`, `collect-leads` e `run-radar-scans` respondendo `405` (nunca `500`). Conclusão: os 503 foram transitórios — provável janela curta bem no meio do `docker restart dizpara_supabase-functions-1` da Task 6 ou da troca de assets durante a finalização do build do Easypanel — não uma regressão introduzida por este trabalho.
