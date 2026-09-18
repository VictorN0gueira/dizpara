# Paginação Unificada — Bloco 1 (Financeiro) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Converter as 3 listas do Financeiro (`MarginTable`, `InvoiceListModal`, `MovementList`) pro padrão único de paginação por página numerada (`PaginationControls`, Bloco 0 já commitado). `MarginTable`/`InvoiceListModal` trocam `p_limit`/`p_offset` por `p_page`/`p_page_size`; `MovementList` ganha paginação real pela primeira vez (hoje só finge, com `slice` client-side).

**Architecture:** Migrations `CREATE OR REPLACE FUNCTION` nas 3 RPCs. Duas delas (`admin_org_margin`, `admin_invoices_list`) mantêm a MESMA assinatura de tipos (`date, date, integer, integer`) — só os NOMES dos parâmetros mudam de `p_limit`/`p_offset` pra `p_page`/`p_page_size`, então o `CREATE OR REPLACE` substitui a função existente sem deixar overload órfão. A terceira (`admin_revenue_movements`) hoje tem só 2 parâmetros (`date, date`) — adicionar `p_page`/`p_page_size` cria uma assinatura de 4 parâmetros, uma função DIFERENTE aos olhos do Postgres (que identifica função por nome+tipos dos parâmetros, não por nome dos parâmetros) — por isso a migration precisa de um `DROP FUNCTION` explícito da versão de 2 parâmetros antes de criar a de 4, senão a versão antiga fica órfã no banco (ainda chamável, sem manutenção).

**Tech Stack:** React 18 + TypeScript + Vite + Tailwind (frontend); Supabase self-hosted — Postgres (PL/pgSQL) + Edge Functions Deno (backend, não tocado neste bloco).

---

## Contexto operacional (repita em toda tarefa que precisar)

- Spec da iniciativa: `docs/superpowers/specs/2026-09-17-paginacao-unificada-admin-design.md` — leia antes de começar.
- Componente compartilhado já existe e foi revisado: `src/shared/ui/pagination-controls.tsx` — `<PaginationControls page={page} totalPages={totalPages} onPageChange={setPage} />`, onde `onPageChange` é `Dispatch<SetStateAction<number>>` (aceita updater funcional, ex. `onPageChange(p => p + 1)`) — **não** é `(page: number) => void`.
- Próxima migration livre: **513**. Confirme com `ls supabase/migrations | tail -3` antes de criar.
- `npx tsc --noEmit -p .` é no-op neste repo — use sempre `pnpm build`.
- Toda migration: dry-run em transação (`BEGIN;`/`ROLLBACK;`) via SSH antes de aplicar de verdade — a aplicação real só acontece na Tarefa 6, com gate explícito de confirmação do usuário.
- **Cuidado redobrado com tipos em `RETURNS TABLE`** — este mesmo bloco (Financeiro) já teve um bug real (`admin_invoices_list`, migration 512): `amount_paid_cents` é `integer` na tabela mas foi declarado `bigint` no `RETURNS TABLE` sem cast, e só quebrou no primeiro teste real via SQL, não na revisão de código nem no `CREATE OR REPLACE FUNCTION`. Ao colar o corpo das funções abaixo, mantenha os tipos EXATAMENTE como já estão nas versões vivas (não "corrija" nem "padronize" nenhum tipo por conta própria) — qualquer coluna nova precisa ter o tipo conferido contra a tabela de origem antes de declarar no `RETURNS TABLE`.
- Depois de aplicar cada migration com RPC: `has_function_privilege` ao vivo pras 3 roles + chamar a RPC de verdade (simulando JWT de superadmin via `SET LOCAL request.jwt.claim.sub`) — não só verificar grants.
- Commits em português, `Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>`.
- **Mudança de assinatura é "breaking"**: depois que a migration for aplicada em produção, qualquer chamada da RPC com os nomes de parâmetro ANTIGOS (`p_limit`/`p_offset`) vai falhar. Migration e deploy do frontend correspondente precisam acontecer JUNTOS na Tarefa 6 (não aplicar a migration sem já ter o frontend pronto pra subir na sequência).
- **Ordenação/busca client-side continua igual ao padrão já aceito no `AdminRadar`**: `MarginTable` tem um recurso de ordenar por coluna (clique no cabeçalho) que hoje já opera só sobre os dados já carregados no cliente — com paginação de verdade, isso passa a ordenar só a página atual, não o conjunto inteiro. Isso é uma limitação JÁ ACEITA no `AdminRadar` (que também ordena/filtra só sobre a página carregada) — não é uma regressão nova introduzida aqui, é consistência com o padrão de referência que o usuário já aprovou. Não implemente ordenação server-side nesta tarefa.

---

## Estrutura de arquivos

**Migrations novas:**
- `supabase/migrations/513_admin_margin_invoices_page_pagination.sql` — converte `admin_org_margin` e `admin_invoices_list` pra `p_page`/`p_page_size`.
- `supabase/migrations/514_admin_revenue_movements_pagination.sql` — dá paginação real a `admin_revenue_movements` (`DROP` da versão de 2 parâmetros + `CREATE` da versão de 4).

**Frontend a alterar:**
- `src/features/admin/components/financeiro/MarginTable.tsx`
- `src/features/admin/components/financeiro/InvoiceListModal.tsx`
- `src/features/admin/components/financeiro/MovementList.tsx`

---

### Task 1: Migration 513 — `admin_org_margin` e `admin_invoices_list` pra `p_page`/`p_page_size`

**Files:**
- Create: `supabase/migrations/513_admin_margin_invoices_page_pagination.sql`

- [x] **Step 1: Confirmar as versões vivas reais**

```bash
cd c:\Users\santo\Documents\Github\diz-para
ls supabase/migrations | tail -3
grep -n "CREATE OR REPLACE FUNCTION public.admin_org_margin" -A 60 supabase/migrations/500_fix_revenue_overview_and_margin_column_bugs.sql
cat supabase/migrations/512_fix_admin_invoices_list_bigint_cast.sql
```
Confirme que 513 é o próximo número livre, e que o corpo das duas funções abaixo bate com o que está nesses dois arquivos (500 = versão viva de `admin_org_margin`; 512 = versão viva de `admin_invoices_list`, já com o fix do cast `::bigint`). Se algo divergir (outra migration mais recente já tiver reescrito alguma delas), use a versão realmente mais recente como base, não estes dois arquivos cegamente.

- [x] **Step 2: Escrever a migration**

Crie `supabase/migrations/513_admin_margin_invoices_page_pagination.sql`:

```sql
-- Migration 513 — converte admin_org_margin e admin_invoices_list de
-- p_limit/p_offset pra p_page/p_page_size, unificando com o padrao de
-- paginacao por pagina numerada adotado em toda a iniciativa (ver
-- docs/superpowers/specs/2026-09-17-paginacao-unificada-admin-design.md).
--
-- As duas funcoes mantem a MESMA assinatura de TIPOS (date, date, integer,
-- integer) -- so os NOMES dos parametros mudam. O Postgres identifica uma
-- funcao por nome+tipos dos parametros, nao pelos nomes deles, entao este
-- CREATE OR REPLACE substitui a funcao existente de verdade, sem deixar
-- nenhum overload orfao no banco. Corpo colado integralmente das versoes
-- vivas (admin_org_margin: migration 500; admin_invoices_list: migration
-- 512, ja com o fix do cast ::bigint em amount_paid_cents) -- unica
-- mudanca real e trocar "LIMIT p_limit OFFSET p_offset" por
-- "LIMIT p_page_size OFFSET (p_page - 1) * p_page_size" no fim de cada
-- funcao, e os nomes dos parametros na assinatura.
--
-- ATENCAO (armadilha ja documentada no CLAUDE.md deste projeto): este
-- mesmo par de RPCs ja teve um bug real de tipo (migration 500 Bug 2:
-- ROUND sem cast; migration 512: integer vs bigint sem cast) que so
-- quebrou no primeiro teste real, nunca na revisao de codigo. Os tipos
-- abaixo sao colados EXATAMENTE como estao nas versoes vivas -- nenhuma
-- coluna teve tipo alterado por esta migration.
CREATE OR REPLACE FUNCTION public.admin_org_margin(
  p_from date, p_to date, p_page integer DEFAULT 1, p_page_size integer DEFAULT 50
)
RETURNS TABLE(
  org_id uuid,
  org_name text,
  revenue_brl_cents bigint,
  fee_brl_cents bigint,
  places_cost_brl_cents bigint,
  ai_cost_brl_cents bigint,
  margin_brl_cents bigint,
  margin_pct numeric,
  total_count bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  WITH inv AS (
    SELECT i.org_id, SUM(i.amount_paid_cents) AS revenue, SUM(COALESCE(i.fee_cents, 0)) AS fee
    FROM public.billing_invoices i
    WHERE i.paid_at::date BETWEEN p_from AND p_to
    GROUP BY i.org_id
  ),
  places AS (
    SELECT p.org_id,
           SUM(p.cost_usd * COALESCE(fx.usd_brl, (SELECT usd_brl FROM public.fx_rates_daily ORDER BY rate_date DESC LIMIT 1))) AS cost_brl
    FROM public.places_api_usage_log p
    LEFT JOIN public.fx_rates_daily fx ON fx.rate_date = p.created_at::date
    WHERE p.created_at::date BETWEEN p_from AND p_to AND p.match_type = 'miss'
    GROUP BY p.org_id
  ),
  ai AS (
    SELECT a.org_id,
           SUM(a.cost_usd * COALESCE(fx.usd_brl, (SELECT usd_brl FROM public.fx_rates_daily ORDER BY rate_date DESC LIMIT 1))) AS cost_brl
    FROM public.ai_usage_log a
    LEFT JOIN public.fx_rates_daily fx ON fx.rate_date = a.created_at::date
    WHERE a.created_at::date BETWEEN p_from AND p_to
    GROUP BY a.org_id
  ),
  combined AS (
    SELECT
      COALESCE(inv.org_id, places.org_id, ai.org_id) AS org_id,
      COALESCE(inv.revenue, 0) AS revenue_cents,
      COALESCE(inv.fee, 0) AS fee_cents,
      COALESCE(ROUND(places.cost_brl * 100), 0)::bigint AS places_cents,
      COALESCE(ROUND(ai.cost_brl * 100), 0)::bigint AS ai_cents
    FROM inv
    FULL OUTER JOIN places ON places.org_id = inv.org_id
    FULL OUTER JOIN ai ON ai.org_id = COALESCE(inv.org_id, places.org_id)
  ),
  total AS (SELECT COUNT(*) AS n FROM combined)
  SELECT
    c.org_id,
    COALESCE(o.name, 'Org excluída'),
    c.revenue_cents,
    c.fee_cents,
    c.places_cents,
    c.ai_cents,
    (c.revenue_cents - c.fee_cents - c.places_cents - c.ai_cents),
    CASE WHEN c.revenue_cents > 0
      THEN ROUND(100.0 * (c.revenue_cents - c.fee_cents - c.places_cents - c.ai_cents) / c.revenue_cents, 2)
      ELSE 0 END,
    total.n
  FROM combined c
  LEFT JOIN public.organizations o ON o.id = c.org_id
  CROSS JOIN total
  ORDER BY (c.revenue_cents - c.fee_cents - c.places_cents - c.ai_cents) ASC
  LIMIT p_page_size OFFSET (p_page - 1) * p_page_size;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_org_margin(date, date, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_org_margin(date, date, integer, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_invoices_list(
  p_from date, p_to date, p_page integer DEFAULT 1, p_page_size integer DEFAULT 50
)
RETURNS TABLE(
  stripe_invoice_id text,
  org_id uuid,
  org_name text,
  amount_paid_cents bigint,
  payment_method_type text,
  payment_method_brand text,
  paid_at timestamptz,
  total_count bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  WITH filtered AS (
    SELECT i.stripe_invoice_id, i.org_id, i.amount_paid_cents, i.payment_method_type, i.payment_method_brand, i.paid_at
    FROM public.billing_invoices i
    WHERE i.paid_at::date BETWEEN p_from AND p_to
  ),
  total AS (SELECT COUNT(*) AS n FROM filtered)
  SELECT
    f.stripe_invoice_id,
    f.org_id,
    COALESCE(o.name, 'Org excluída'),
    f.amount_paid_cents::bigint,
    f.payment_method_type,
    f.payment_method_brand,
    f.paid_at,
    total.n
  FROM filtered f
  LEFT JOIN public.organizations o ON o.id = f.org_id
  CROSS JOIN total
  ORDER BY f.paid_at DESC
  LIMIT p_page_size OFFSET (p_page - 1) * p_page_size;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_invoices_list(date, date, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_invoices_list(date, date, integer, integer) TO authenticated;
```

- [x] **Step 3: Conferência linha a linha contra as versões vivas**

```bash
cd c:\Users\santo\Documents\Github\diz-para
diff <(sed -n '/CREATE OR REPLACE FUNCTION public.admin_org_margin/,/GRANT EXECUTE ON FUNCTION public.admin_org_margin/p' supabase/migrations/500_fix_revenue_overview_and_margin_column_bugs.sql) <(sed -n '/CREATE OR REPLACE FUNCTION public.admin_org_margin/,/GRANT EXECUTE ON FUNCTION public.admin_org_margin/p' supabase/migrations/513_admin_margin_invoices_page_pagination.sql)
```
Objetivo: confirmar visualmente que a ÚNICA diferença real é a assinatura (`p_limit integer DEFAULT 100, p_offset integer DEFAULT 0` → `p_page integer DEFAULT 1, p_page_size integer DEFAULT 50`) e a linha final (`LIMIT p_limit OFFSET p_offset` → `LIMIT p_page_size OFFSET (p_page - 1) * p_page_size`). Repita o mesmo raciocínio (manualmente, o `admin_invoices_list` é menor) comparando contra a migration 512.

- [x] **Step 4: Commit**

```bash
git add supabase/migrations/513_admin_margin_invoices_page_pagination.sql
git commit -m "$(cat <<'EOF'
feat(admin): admin_org_margin e admin_invoices_list usam p_page/p_page_size

Parte do Bloco 1 da iniciativa de paginacao unificada. Mesma assinatura
de tipos (date, date, integer, integer) -- CREATE OR REPLACE substitui
a funcao existente sem deixar overload orfao, so os nomes dos parametros
mudam de p_limit/p_offset pra p_page/p_page_size.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Migration 514 — `admin_revenue_movements` ganha paginação real

**Files:**
- Create: `supabase/migrations/514_admin_revenue_movements_pagination.sql`

- [x] **Step 1: Confirmar a versão viva real**

```bash
cd c:\Users\santo\Documents\Github\diz-para
grep -rn "CREATE OR REPLACE FUNCTION public.admin_revenue_movements" supabase/migrations/
```
Confirme qual é a migration mais recente que define essa função (esperado: `497_billing_rpcs.sql`, com assinatura `(p_from date, p_to date)`, sem paginação). Se houver uma reescrita mais recente, use essa como base.

- [x] **Step 2: Escrever a migration**

Crie `supabase/migrations/514_admin_revenue_movements_pagination.sql`:

```sql
-- Migration 514 — da paginacao real a admin_revenue_movements, que ate
-- aqui trazia o periodo inteiro de uma vez (a "paginacao" no frontend era
-- so slice client-side de um array ja 100% carregado -- achado real da
-- auditoria de paginacao, ver docs/superpowers/specs/2026-09-17-paginacao-unificada-admin-design.md).
--
-- A assinatura muda de 2 pra 4 parametros (date, date) -> (date, date,
-- integer, integer) -- uma funcao DIFERENTE aos olhos do Postgres (que
-- identifica funcao por nome+tipos dos parametros). Por isso o DROP
-- explicito abaixo: sem ele, a versao de 2 parametros ficaria orfa no
-- banco, ainda chamavel, sem manutencao.
--
-- Logica de deteccao de evento (entrada/saida/troca_plano via LAG sobre
-- billing_daily_snapshot) colada integralmente da versao viva (migration
-- 497) -- so reestruturada em duas CTEs (ranked -> filtered) pra poder
-- envolver com o CTE de total/paginacao no final, sem mudar a logica de
-- deteccao em si. O calculo de prev_plan/prev_mrr/prev_is_paying via LAG
-- PRECISA rodar sobre TODO o historico da entidade (particionado, sem
-- filtro de data) antes do filtro por p_from/p_to -- por isso a paginacao
-- (LIMIT/OFFSET) so entra na ultima etapa (filtered), nunca antes.
DROP FUNCTION IF EXISTS public.admin_revenue_movements(date, date);

CREATE OR REPLACE FUNCTION public.admin_revenue_movements(
  p_from date, p_to date, p_page integer DEFAULT 1, p_page_size integer DEFAULT 20
)
RETURNS TABLE(
  event_date date,
  org_id uuid,
  org_name text,
  event_type text,
  plan_before text,
  plan_after text,
  mrr_before_cents integer,
  mrr_after_cents integer,
  total_count bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT is_platform_admin() THEN
    RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  WITH ranked AS (
    SELECT s.*,
           COALESCE(s.org_id::text, s.stripe_subscription_id, s.id::text) AS entity_key,
           LAG(s.plan) OVER w AS prev_plan, LAG(s.mrr_cents) OVER w AS prev_mrr,
           LAG(s.is_paying) OVER w AS prev_is_paying
    FROM public.billing_daily_snapshot s
    WINDOW w AS (PARTITION BY COALESCE(s.org_id::text, s.stripe_subscription_id, s.id::text) ORDER BY s.snapshot_date)
  ),
  filtered AS (
    SELECT
      r.snapshot_date,
      r.org_id,
      CASE
        WHEN r.is_paying AND NOT COALESCE(r.prev_is_paying, false) THEN 'entrada'
        WHEN NOT r.is_paying AND COALESCE(r.prev_is_paying, false) THEN 'saida'
        WHEN r.plan IS DISTINCT FROM r.prev_plan AND r.prev_plan IS NOT NULL THEN 'troca_plano'
        ELSE NULL
      END AS event_type,
      r.prev_plan,
      r.plan,
      COALESCE(r.prev_mrr, 0) AS prev_mrr,
      r.mrr_cents
    FROM ranked r
    WHERE r.snapshot_date >= p_from AND r.snapshot_date <= p_to
      AND (
        (r.is_paying AND NOT COALESCE(r.prev_is_paying, false)) OR
        (NOT r.is_paying AND COALESCE(r.prev_is_paying, false)) OR
        (r.plan IS DISTINCT FROM r.prev_plan AND r.prev_plan IS NOT NULL)
      )
  ),
  total AS (SELECT COUNT(*) AS n FROM filtered)
  SELECT
    f.snapshot_date,
    f.org_id,
    COALESCE(o.name, 'Org excluída'),
    f.event_type,
    f.prev_plan,
    f.plan,
    f.prev_mrr,
    f.mrr_cents,
    total.n
  FROM filtered f
  LEFT JOIN public.organizations o ON o.id = f.org_id
  CROSS JOIN total
  ORDER BY f.snapshot_date DESC
  LIMIT p_page_size OFFSET (p_page - 1) * p_page_size;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_revenue_movements(date, date, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_revenue_movements(date, date, integer, integer) TO authenticated;
```

**Ponto de atenção pra quem executar**: `mrr_before_cents`/`mrr_after_cents` continuam `integer` (não `bigint`) no `RETURNS TABLE`, exatamente como na versão original — `billing_daily_snapshot.mrr_cents` é `integer NOT NULL` (migration 496) e `LAG()` preserva o tipo da coluna de origem, então não precisa de nenhum cast aqui. Não "corrija" pra `bigint` por precaução — isso NÃO é o mesmo bug da migration 512 (lá o problema era declarar `bigint` sem cast quando a coluna de origem era `integer`; aqui a declaração já é `integer`, batendo com a origem).

- [x] **Step 3: Commit**

```bash
git add supabase/migrations/514_admin_revenue_movements_pagination.sql
git commit -m "$(cat <<'EOF'
feat(admin): admin_revenue_movements ganha paginacao real

Ate aqui a RPC trazia o periodo inteiro de uma vez -- o "carregar mais"
do frontend era so slice client-side de um array ja 100% carregado.
Assinatura muda de 2 pra 4 parametros (drop explicito da versao antiga
pra nao deixar overload orfao). Logica de deteccao de evento via LAG
preservada integralmente, so reestruturada em CTEs pra permitir paginar
so no final (o calculo de prev_plan/prev_mrr precisa do historico
completo da entidade antes do filtro de periodo).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Frontend — `MarginTable.tsx` usa página numerada

**Files:**
- Modify: `src/features/admin/components/financeiro/MarginTable.tsx`

- [x] **Step 1: Confirmar o estado real do arquivo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
cat src/features/admin/components/financeiro/MarginTable.tsx
```
(Arquivo pequeno, ~132 linhas — releia inteiro, não só grep.)

- [x] **Step 2: Reescrever o arquivo**

Substitua o conteúdo de `src/features/admin/components/financeiro/MarginTable.tsx` por:

```tsx
// Tabela de margem por cliente (receita − taxa Stripe − custo Places − custo
// IA) no período — consome admin_org_margin (migration 497, corrigida na
// 500, e convertida pra p_page/p_page_size na 513). Ordenável por coluna
// (só dentro da página atual — mesma limitação já aceita no AdminRadar,
// não é regressão nova, ver docs/superpowers/specs/2026-09-17-paginacao-unificada-admin-design.md),
// pior margem primeiro por padrão pra chamar atenção pra clientes deficitários.
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/admin'
import { PaginationControls } from '@/shared/ui/pagination-controls'
import { CircleNotch, CaretUp, CaretDown } from '@phosphor-icons/react'

interface MarginRow {
  org_id: string | null
  org_name: string
  revenue_brl_cents: number
  fee_brl_cents: number
  places_cost_brl_cents: number
  ai_cost_brl_cents: number
  margin_brl_cents: number
  margin_pct: number
  total_count: number
}

type SortKey = 'org_name' | 'revenue_brl_cents' | 'margin_brl_cents' | 'margin_pct'

const PAGE_SIZE = 50

export function MarginTable({ from, to }: { from: string; to: string }) {
  const [sortKey, setSortKey] = useState<SortKey>('margin_brl_cents')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc') // pior margem primeiro por padrão
  const [page, setPage] = useState(1)

  // Reseta pra primeira página sempre que o período muda -- senão a página
  // 3 de um período anterior ficaria selecionada indevidamente num período
  // novo (mesmo padrão já usado nesta tela antes da conversão pra página
  // numerada).
  useEffect(() => { setPage(1) }, [from, to])

  const { data, isLoading, isFetching, error } = useQuery<MarginRow[]>({
    queryKey: ['admin-org-margin', from, to, page],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_org_margin' as never, { p_from: from, p_to: to, p_page: page, p_page_size: PAGE_SIZE } as never)
      if (error) throw error
      return (data ?? []) as MarginRow[]
    },
    // Mantém os dados anteriores visíveis durante o refetch da página nova
    // -- sem isso, trocar de página mudaria a queryKey e isLoading voltaria
    // a true, escondendo a tabela inteira atrás do spinner de carregamento
    // inicial em vez de só mostrar o estado de transição.
    placeholderData: prev => prev,
  })

  if (isLoading) return <div className="py-10 flex justify-center"><CircleNotch size={20} className="animate-spin text-muted-foreground/50" /></div>
  // Erro checado antes do estado vazio -- sem isso uma falha na RPC caía no
  // mesmo "Sem faturas pagas...", indistinguível de vazio genuíno (achado
  // real na revisão de qualidade da Tarefa 13, 2026-09-16).
  if (error) return <p className="text-sm text-red-500 py-6 text-center">Erro ao carregar margem por cliente: {error instanceof Error ? error.message : 'erro desconhecido'}</p>
  if (!data || data.length === 0) return <p className="text-sm text-muted-foreground py-6 text-center">Sem faturas pagas no período — rode a carga histórica.</p>

  // total_count vem replicado em toda linha pela RPC (admin_org_margin).
  const totalCount = data[0]?.total_count ?? 0
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))

  const sorted = [...data].sort((a, b) => {
    const va = a[sortKey], vb = b[sortKey]
    const cmp = typeof va === 'string' ? va.localeCompare(vb as string) : (va as number) - (vb as number)
    return sortDir === 'asc' ? cmp : -cmp
  })

  function toggleSort(key: SortKey) {
    if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    else { setSortKey(key); setSortDir('asc') }
  }

  const columns: { key: SortKey; label: string }[] = [
    { key: 'org_name', label: 'Organização' },
    { key: 'revenue_brl_cents', label: 'Receita' },
    { key: 'margin_brl_cents', label: 'Margem' },
    { key: 'margin_pct', label: 'Margem %' },
  ]

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left">
            {columns.map((c) => (
              <th key={c.key} className="px-4 py-2 font-semibold text-muted-foreground cursor-pointer select-none" onClick={() => toggleSort(c.key)}>
                <span className="inline-flex items-center gap-1">
                  {c.label}
                  {sortKey === c.key && (sortDir === 'asc' ? <CaretUp size={11} /> : <CaretDown size={11} />)}
                </span>
              </th>
            ))}
            <th className="px-4 py-2 font-semibold text-muted-foreground text-right">Places</th>
            <th className="px-4 py-2 font-semibold text-muted-foreground text-right">IA</th>
            <th className="px-4 py-2 font-semibold text-muted-foreground text-right">Taxa Stripe</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {sorted.map((r, i) => (
            // org_id pode ser null (org já excluída) -- usa o índice como
            // desempate pra não colidir a key entre múltiplas linhas "excluída".
            <tr key={r.org_id ?? `excluida-${i}`} className={r.margin_brl_cents < 0 ? 'bg-red-500/5' : undefined}>
              <td className="px-4 py-2.5 font-medium">{r.org_name}</td>
              <td className="px-4 py-2.5 font-mono">{formatBRL(r.revenue_brl_cents)}</td>
              <td className={`px-4 py-2.5 font-mono font-semibold ${r.margin_brl_cents < 0 ? 'text-red-500' : ''}`}>{formatBRL(r.margin_brl_cents)}</td>
              <td className={`px-4 py-2.5 font-mono ${r.margin_pct < 0 ? 'text-red-500' : 'text-muted-foreground'}`}>{r.margin_pct.toFixed(1)}%</td>
              <td className="px-4 py-2.5 font-mono text-right text-muted-foreground">{formatBRL(r.places_cost_brl_cents)}</td>
              <td className="px-4 py-2.5 font-mono text-right text-muted-foreground">{formatBRL(r.ai_cost_brl_cents)}</td>
              <td className="px-4 py-2.5 font-mono text-right text-muted-foreground">{formatBRL(r.fee_brl_cents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <PaginationControls page={page} totalPages={totalPages} onPageChange={setPage} />
      {isFetching && (
        <div className="px-4 py-2 flex justify-center">
          <CircleNotch size={14} className="animate-spin text-muted-foreground/50" />
        </div>
      )}
    </div>
  )
}
```

Note: `Button` não é mais importado (o botão "Carregar mais" foi removido) — confirme que não sobra import não utilizado.

- [x] **Step 3: Verificar com `pnpm build`**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```
Esperado: limpo.

- [x] **Step 4: Commit**

```bash
git add src/features/admin/components/financeiro/MarginTable.tsx
git commit -m "$(cat <<'EOF'
feat(admin): MarginTable usa pagina numerada (PaginationControls)

Troca limit crescente + "Carregar mais" por page + PaginationControls,
seguindo o padrao unico da iniciativa. RPC ainda nao aplicada em
producao -- migration 513 (Tarefa 1) precisa ser aplicada junto do
deploy deste frontend (Tarefa 6), senao a chamada com p_page/p_page_size
falha contra a versao antiga da RPC (p_limit/p_offset).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Frontend — `InvoiceListModal.tsx` usa página numerada

**Files:**
- Modify: `src/features/admin/components/financeiro/InvoiceListModal.tsx`

- [x] **Step 1: Confirmar o estado real do arquivo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
cat src/features/admin/components/financeiro/InvoiceListModal.tsx
```

- [x] **Step 2: Reescrever o arquivo**

Substitua o conteúdo de `src/features/admin/components/financeiro/InvoiceListModal.tsx` por:

```tsx
// Modal de detalhe do card de metodo de pagamento -- lista paginada de
// faturas do periodo (admin_invoices_list, migration 511/512, convertida
// pra p_page/p_page_size na 513).
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleNotch, Warning } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/admin'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { PaginationControls } from '@/shared/ui/pagination-controls'

const PAGE_SIZE = 50

interface InvoiceRow {
  stripe_invoice_id: string
  org_id: string | null
  org_name: string
  amount_paid_cents: number
  payment_method_type: string | null
  payment_method_brand: string | null
  paid_at: string
  total_count: number
}

function methodLabel(type: string | null, brand: string | null): string {
  if (!type) return 'Desconhecido'
  const typeLabels: Record<string, string> = { card: 'Cartão', boleto: 'Boleto', pix: 'Pix' }
  const base = typeLabels[type] ?? type
  if (type === 'card' && brand) {
    return `${base} (${brand.charAt(0).toUpperCase()}${brand.slice(1)})`
  }
  return base
}

interface Props {
  from: string
  to: string
  onClose: () => void
}

export function InvoiceListModal({ from, to, onClose }: Props) {
  const [page, setPage] = useState(1)

  useEffect(() => { setPage(1) }, [from, to])

  const { data, isLoading, isFetching, error } = useQuery<InvoiceRow[]>({
    queryKey: ['admin-invoices-list', from, to, page],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_invoices_list' as never, { p_from: from, p_to: to, p_page: page, p_page_size: PAGE_SIZE } as never)
      if (error) throw error
      return (data ?? []) as InvoiceRow[]
    },
    placeholderData: prev => prev,
  })

  const totalCount = data?.[0]?.total_count ?? 0
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Faturas pagas no período</DialogTitle>
        </DialogHeader>

        {isLoading ? (
          <div className="py-10 flex justify-center"><CircleNotch size={20} className="animate-spin text-muted-foreground/50" /></div>
        ) : error ? (
          <p className="text-sm text-red-500 py-6 text-center">Erro ao carregar faturas: {error instanceof Error ? error.message : 'erro desconhecido'}</p>
        ) : !data || data.length === 0 ? (
          <div className="py-8 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
            <Warning size={20} className="text-amber-500" />
            Nenhuma fatura paga no período.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="py-1.5 pr-2">Quando</th>
                  <th className="py-1.5 pr-2">Organização</th>
                  <th className="py-1.5 pr-2">Valor</th>
                  <th className="py-1.5">Método</th>
                </tr>
              </thead>
              <tbody>
                {data.map(inv => (
                  <tr key={inv.stripe_invoice_id} className="border-b border-border/50">
                    <td className="py-1.5 pr-2 whitespace-nowrap">{new Date(inv.paid_at).toLocaleString('pt-BR')}</td>
                    <td className="py-1.5 pr-2 truncate max-w-[160px]">{inv.org_name}</td>
                    <td className="py-1.5 pr-2 font-mono">{formatBRL(inv.amount_paid_cents)}</td>
                    <td className="py-1.5">{methodLabel(inv.payment_method_type, inv.payment_method_brand)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <PaginationControls page={page} totalPages={totalPages} onPageChange={setPage} />
        {isFetching && !isLoading && (
          <div className="pt-2 flex justify-center">
            <CircleNotch size={14} className="animate-spin text-muted-foreground/50" />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
```

Note: `Button` não é mais importado (era só usado pelo botão "Carregar mais").

- [x] **Step 3: Verificar com `pnpm build`**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```

- [x] **Step 4: Commit**

```bash
git add src/features/admin/components/financeiro/InvoiceListModal.tsx
git commit -m "$(cat <<'EOF'
feat(admin): InvoiceListModal usa pagina numerada (PaginationControls)

Mesma conversao da Tarefa 3, aplicada ao modal de faturas.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: Frontend — `MovementList.tsx` ganha paginação real

**Files:**
- Modify: `src/features/admin/components/financeiro/MovementList.tsx`

- [x] **Step 1: Confirmar o estado real do arquivo**

```bash
cd c:\Users\santo\Documents\Github\diz-para
cat src/features/admin/components/financeiro/MovementList.tsx
```

- [x] **Step 2: Reescrever o arquivo**

Substitua o conteúdo de `src/features/admin/components/financeiro/MovementList.tsx` por:

```tsx
// Lista de movimentações de MRR (entrada/saída/troca de plano) no período —
// consome admin_revenue_movements (migration 497, convertida pra
// p_page/p_page_size real na 514 -- antes disso a RPC trazia o período
// inteiro e a "paginação" era só slice client-side de um array já 100%
// carregado).
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { supabase } from '@/shared/lib/supabase'
import { formatBRL } from '@/shared/lib/admin'
import { PaginationControls } from '@/shared/ui/pagination-controls'
import { CircleNotch, ArrowUp, ArrowDown, ArrowsLeftRight } from '@phosphor-icons/react'

interface Movement {
  event_date: string
  org_id: string
  org_name: string
  event_type: 'entrada' | 'saida' | 'troca_plano'
  plan_before: string | null
  plan_after: string | null
  mrr_before_cents: number
  mrr_after_cents: number
  total_count: number
}

const EVENT_LABEL: Record<Movement['event_type'], { label: string; icon: React.ElementType; color: string }> = {
  entrada: { label: 'Entrada', icon: ArrowUp, color: 'text-brand-lime' },
  saida: { label: 'Saída', icon: ArrowDown, color: 'text-red-500' },
  troca_plano: { label: 'Troca de plano', icon: ArrowsLeftRight, color: 'text-brand-blue' },
}

const PAGE_SIZE = 20

export function MovementList({ from, to }: { from: string; to: string }) {
  const [page, setPage] = useState(1)

  // Reseta pra primeira página sempre que o período muda -- mesmo padrão já
  // usado antes da conversão pra página numerada.
  useEffect(() => { setPage(1) }, [from, to])

  const { data, isLoading, error } = useQuery<Movement[]>({
    queryKey: ['admin-revenue-movements', from, to, page],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_revenue_movements' as never, { p_from: from, p_to: to, p_page: page, p_page_size: PAGE_SIZE } as never)
      if (error) throw error
      return (data ?? []) as Movement[]
    },
    placeholderData: prev => prev,
  })

  if (isLoading) return <div className="py-10 flex justify-center"><CircleNotch size={20} className="animate-spin text-muted-foreground/50" /></div>
  // Erro checado antes do estado vazio -- sem isso uma falha na RPC caía no
  // mesmo "Nenhuma movimentação...", indistinguível de vazio genuíno (achado
  // real na revisão de qualidade da Tarefa 13, 2026-09-16).
  if (error) return <p className="text-sm text-red-500 py-6 text-center">Erro ao carregar movimentações: {error instanceof Error ? error.message : 'erro desconhecido'}</p>
  if (!data || data.length === 0) return <p className="text-sm text-muted-foreground py-6 text-center">Nenhuma movimentação no período.</p>

  const totalCount = data[0]?.total_count ?? 0
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))

  return (
    <>
      <div className="divide-y">
        {data.map((m, i) => {
          const cfg = EVENT_LABEL[m.event_type]
          const Icon = cfg.icon
          return (
            <div key={`${m.org_id}-${m.event_date}-${i}`} className="px-6 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <Icon size={16} weight="bold" className={cfg.color} />
                <div className="min-w-0">
                  <p className="font-semibold text-sm truncate">{m.org_name}</p>
                  <p className="text-xs text-muted-foreground">
                    {cfg.label}
                    {m.event_type === 'troca_plano' && ` · ${m.plan_before} → ${m.plan_after}`}
                    {/* T00:00:00 força parsing como hora local — sem isso a data "volta"
                        um dia no Brasil (mesmo bug de timezone corrigido na Tarefa 12). */}
                    {' · '}{new Date(`${m.event_date}T00:00:00`).toLocaleDateString('pt-BR')}
                  </p>
                </div>
              </div>
              <span className={`font-mono text-sm font-semibold flex-shrink-0 ${cfg.color}`}>
                {m.event_type === 'saida' ? '−' : '+'}{formatBRL(Math.abs(m.mrr_after_cents - m.mrr_before_cents))}
              </span>
            </div>
          )
        })}
      </div>
      <PaginationControls page={page} totalPages={totalPages} onPageChange={setPage} />
    </>
  )
}
```

Note: `Button` não é mais importado.

- [x] **Step 3: Verificar com `pnpm build`**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm build
```

- [x] **Step 4: Commit**

```bash
git add src/features/admin/components/financeiro/MovementList.tsx
git commit -m "$(cat <<'EOF'
feat(admin): MovementList ganha paginacao real (PaginationControls)

Ate aqui o "Carregar mais" so fazia slice client-side de um array ja
100% carregado (a RPC nunca teve p_limit). Agora usa page real +
PaginationControls, mesmo padrao dos outros 2 componentes deste bloco.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: Aplicar em produção + verificação

**Files:** nenhum arquivo novo — só deploy e verificação.

- [x] **Step 1: Parar aqui e pedir confirmação explícita do usuário**

Esta tarefa aplica 2 migrations em produção que RECRIAM 3 RPCs já usadas ativamente pela tela `/admin/financeiro` — mudança de assinatura "breaking" (nomes de parâmetro mudam). Migration e frontend precisam ser aplicados JUNTOS, na mesma janela. **Não prossiga sem confirmação explícita nesta conversa.**

- [x] **Step 2: Aplicar as 2 migrations em sequência, cada uma com dry-run antes**

Ordem: 513 → 514. Dry-run de cada uma (`BEGIN;`/`ROLLBACK;` via SSH). Preste atenção especial no dry-run da 514: dentro da mesma transação de teste, depois do `DROP FUNCTION`/`CREATE FUNCTION`, rode `SELECT * FROM admin_revenue_movements(CURRENT_DATE - 30, CURRENT_DATE, 1, 20);` de verdade (como `postgres`, mesmo sem contexto de JWT — vai falhar com "Acesso negado", o que já PROVA que a função existe e o guard funciona; pra testar o retorno de dado de verdade, simule o JWT como já feito nos blocos anteriores) e confirme que não dá erro de "structure of query does not match function result type" (a lição da migration 512 — testar de verdade, não só a criação).

Depois de confirmado, aplique as 2 de verdade.

- [x] **Step 3: Verificar grants e chamar as 3 RPCs de verdade**

```sql
SELECT has_function_privilege('authenticated', 'public.admin_org_margin(date,date,integer,integer)', 'EXECUTE');
SELECT has_function_privilege('authenticated', 'public.admin_invoices_list(date,date,integer,integer)', 'EXECUTE');
SELECT has_function_privilege('authenticated', 'public.admin_revenue_movements(date,date,integer,integer)', 'EXECUTE');
-- Esperado: t nas 3. Confirme tambem f pra public/anon nas 3 (mesmo padrao das outras tarefas).
```

Simule o JWT de superadmin real (`SET LOCAL role authenticated; SET LOCAL request.jwt.claim.sub = '<user_id real>';`) e chame as 3 com `p_page=1, p_page_size=<PAGE_SIZE de cada tela>` dentro de uma transação de teste — confirme que cada uma retorna linhas com a coluna `total_count` presente e coerente com o volume real de dado.

**Confirme também que a versão antiga de `admin_revenue_movements(date, date)` (2 parâmetros) não existe mais**:
```sql
SELECT proname, pronargs FROM pg_proc WHERE proname = 'admin_revenue_movements';
-- Esperado: 1 linha só, pronargs = 4.
```

- [x] **Step 4: Deploy do frontend, verificado por conteúdo**

Confirme `git push origin main` feito. Dispare o deploy conforme `docs/runbooks/deploy-frontend-easypanel.md`. Ache o chunk real onde `AdminFinanceiro` é carregado, confirme por conteúdo (string literal nova, ou ausência da string antiga "Carregar mais" nesse chunk específico — como as 3 listas deste bloco perderam esse botão, sua ausência no chunk de Financeiro é um sinal de que o deploy pegou).

- [x] **Step 5: Verificação visual real em produção**

Login como superadmin, abrir `/admin/financeiro`. Confirmar: card "Margem por cliente" mostra `◄ Página 1 de N ►` em vez de "Carregar mais" (se houver mais de 50 orgs — com o volume atual pode não ter mais de 1 página, o que é esperado, `PaginationControls` retorna `null` nesse caso); mesma verificação pro modal de "Método de pagamento" (clique no card, confirme paginação no modal); mesma verificação pro bloco "Movimentações do mês".

- [x] **Step 6: Commit final**

```bash
git add docs/superpowers/plans/2026-09-17-paginacao-bloco1-financeiro-plan.md
git commit -m "$(cat <<'EOF'
docs: marca o Bloco 1 (Financeiro) da paginacao unificada como concluido

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
git push origin main
```

(Marque todos os checkboxes deste plano como `- [x]` antes de commitar.)

---

## Self-Review (feito pelo autor do plano, não uma tarefa a executar)

- **Cobertura**: as 3 telas do bloco (`MarginTable`, `InvoiceListModal`, `MovementList`) têm tarefa de RPC + tarefa de frontend correspondente.
- **Sem placeholders**: todo bloco de código é completo, corpo das RPCs colado integralmente das versões vivas confirmadas nesta sessão.
- **Consistência de tipos**: nenhum tipo de coluna foi alterado nas 3 RPCs — só assinatura de parâmetros e a cláusula final `LIMIT`/`OFFSET`. `total_count bigint` é a única coluna nova em todas (mesmo padrão já usado em `admin_radar_monitors_overview`).
- **Risco identificado e mitigado**: mudança de assinatura "breaking" — migration e frontend deploy precisam andar juntos na Tarefa 6, documentado explicitamente.
- **Precedente de bug real respeitado**: a nota sobre `mrr_before_cents`/`mrr_after_cents` continuarem `integer` (não confundir com o bug da migration 512) foi incluída explicitamente pra quem for implementar não "corrigir" um tipo que já está certo.
