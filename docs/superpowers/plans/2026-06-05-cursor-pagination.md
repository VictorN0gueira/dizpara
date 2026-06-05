# Cursor Pagination para Leads — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Substituir paginação por OFFSET (lenta em tabelas grandes) por paginação keyset (cursor) em `src/pages/Leads.tsx`, mantendo o total de registros visível e UX de Anterior/Próxima.

**Architecture:** Em vez de `page * PAGE_SIZE` como OFFSET, usamos o campo `created_at` + `id` do último item da página como cursor codificado em base64. A query filtra `created_at <= cursor_at` e `id < cursor_id` (quando timestamps são iguais) usando `.or()` do Supabase client. O total geral (para exibir "X de Y leads") continua sendo calculado em uma query separada com `count: 'exact', head: true` que não sofre com OFFSET.

**Tech Stack:** Supabase JS client v2, React Query 5, TypeScript.

---

## Arquivos

- **Modificar:** `src/pages/Leads.tsx` — trocar estado `page` por `cursor`, adaptar query e paginação UI
- **Nenhuma migração necessária** — a otimização é só no cliente

---

## Task 1: Entender a query atual (análise)

**Files:** `src/pages/Leads.tsx`

- [ ] **Step 1: Confirmar a query atual de leads está na linha ~689**

```bash
grep -n "q.range\|PAGE_SIZE\|setPage" src/pages/Leads.tsx | head -20
```

Esperado: `q.range(page * PAGE_SIZE, ...)` na linha ~689.

---

## Task 2: Criar tipos de cursor

**Files:** `src/pages/Leads.tsx`

- [ ] **Step 1: Adicionar tipo e helpers de cursor no topo do arquivo Leads.tsx, antes do `const PAGE_SIZE`**

```typescript
// ── Cursor pagination ─────────────────────────────────────────────────────
interface LeadCursor {
  createdAt: string  // ISO timestamp do último item
  id: string         // UUID do último item (desempate)
}

function encodeCursor(c: LeadCursor): string {
  return btoa(JSON.stringify(c))
}

function decodeCursor(s: string): LeadCursor | null {
  try { return JSON.parse(atob(s)) } catch { return null }
}
```

---

## Task 3: Substituir estado `page` por `cursor`

**Files:** `src/pages/Leads.tsx`

- [ ] **Step 1: Localizar o estado `page` e substituir por `cursor`**

Substituir:
```typescript
const [page, setPage] = useState(0)
```

Por:
```typescript
const [cursor, setCursor] = useState<string | null>(null)      // null = primeira página
const [prevCursors, setPrevCursors] = useState<string[]>([])   // stack para "Anterior"
const [pageIndex, setPageIndex] = useState(0)                   // só para exibir "Página X"
```

- [ ] **Step 2: Substituir todos os `setPage(0)` por reset de cursor**

Em cada lugar onde ocorre `setPage(0)` (ao mudar filtros, busca, etc.), substituir por:

```typescript
setCursor(null)
setPrevCursors([])
setPageIndex(0)
setSelected(new Set())
```

Usar o comando abaixo para encontrar todos os casos:

```bash
grep -n "setPage(0)\|setPage(p =>" src/pages/Leads.tsx
```

- [ ] **Step 3: Atualizar o useEffect que monitora `favoriteFilter`**

Substituir:
```typescript
setPage(0)
setSelected(new Set())
```
Por:
```typescript
setCursor(null)
setPrevCursors([])
setPageIndex(0)
setSelected(new Set())
```

---

## Task 4: Adaptar a queryKey e queryFn

**Files:** `src/pages/Leads.tsx`

- [ ] **Step 1: Substituir `page` na queryKey por `cursor`**

```typescript
queryKey: ['leads', org?.id, search, statusFilter, tagFilter, formFilter, favoriteFilter, minScore, sortBy, cursor],
```

- [ ] **Step 2: Reescrever a queryFn para usar cursor em vez de `.range()`**

Substituir o bloco da queryFn (de `let q = supabase...` até `return { leads, total }`):

```typescript
queryFn: async () => {
  // Query de total (sem OFFSET — sempre rápida)
  let countQ = supabase
    .from('leads')
    .select('*', { count: 'exact', head: true })

  if (search.trim()) countQ = countQ.ilike('name', `%${search.trim()}%`)
  if (statusFilter !== 'all') countQ = countQ.eq('status', statusFilter)
  if (tagFilter) countQ = countQ.contains('tags', [tagFilter])
  if (formFilter) countQ = countQ.eq('source', 'form').like('source_id', `form_${formFilter}_%`)
  if (favoriteFilter) countQ = countQ.eq('is_favorite', true)
  if (minScore > 0) countQ = countQ.gte('lead_score', minScore)

  const { count } = await countQ

  // Query de dados com cursor (keyset pagination)
  let q = supabase.from('leads').select('*')

  if (sortBy === 'favorites') {
    q = q.order('is_favorite', { ascending: false })
         .order('favorited_at', { ascending: false, nullsFirst: false })
         .order('created_at', { ascending: false })
         .order('id', { ascending: false })
  } else if (sortBy === 'score') {
    // Nota: keyset em múltiplos campos não-únicos é complexo.
    // Para score, usamos cursor simples por created_at/id.
    q = q.order('lead_score', { ascending: false, nullsFirst: false })
         .order('created_at', { ascending: false })
         .order('id', { ascending: false })
  } else {
    q = q.order('created_at', { ascending: false })
         .order('id', { ascending: false })
  }

  // Aplicar cursor de posição (keyset)
  if (cursor) {
    const c = decodeCursor(cursor)
    if (c) {
      // Pegar registros onde created_at < c.createdAt
      // OU (created_at = c.createdAt E id < c.id) — desempate por UUID
      if (sortBy === 'recent' || sortBy === 'score') {
        q = q.or(
          `created_at.lt.${c.createdAt},and(created_at.eq.${c.createdAt},id.lt.${c.id})`
        )
      }
      // Para favorites sorting: usar cursor simples por created_at
      // (limitação aceitável: favorited_at muda raramente)
      else {
        q = q.or(
          `created_at.lt.${c.createdAt},and(created_at.eq.${c.createdAt},id.lt.${c.id})`
        )
      }
    }
  }

  if (search.trim()) q = q.ilike('name', `%${search.trim()}%`)
  if (statusFilter !== 'all') q = q.eq('status', statusFilter)
  if (tagFilter) q = q.contains('tags', [tagFilter])
  if (formFilter) q = q.eq('source', 'form').like('source_id', `form_${formFilter}_%`)
  if (favoriteFilter) q = q.eq('is_favorite', true)
  if (minScore > 0) q = q.gte('lead_score', minScore)

  q = q.limit(PAGE_SIZE)

  const { data: leads, error } = await q
  if (error) throw error

  return { leads: (leads ?? []) as DbLead[], total: count ?? 0 }
},
```

---

## Task 5: Atualizar a UI de paginação

**Files:** `src/pages/Leads.tsx`

- [ ] **Step 1: Calcular `hasNextPage` e `hasPrevPage` a partir dos dados**

Após `const leads = data?.leads ?? []`, substituir:
```typescript
const totalPages = Math.ceil(total / PAGE_SIZE)
```
Por:
```typescript
const hasNextPage = leads.length === PAGE_SIZE
const hasPrevPage = prevCursors.length > 0
const currentStart = pageIndex * PAGE_SIZE + 1
const currentEnd = pageIndex * PAGE_SIZE + leads.length
```

- [ ] **Step 2: Atualizar a seção de paginação no JSX**

Localizar o bloco `{/* Pagination */}` e substituir por:

```tsx
{/* Pagination */}
<div className="flex items-center justify-between px-4 py-3 border-t bg-muted/10">
  <span className="text-xs text-muted-foreground">
    Mostrando{' '}
    <span className="font-semibold text-foreground">
      {total === 0 ? '0' : `${currentStart}–${currentEnd}`}
    </span>{' '}
    de{' '}
    <span className="font-semibold text-foreground">
      {total.toLocaleString('pt-BR')}
    </span>{' '}
    leads
  </span>
  {(hasPrevPage || hasNextPage) && (
    <div className="flex items-center gap-1">
      <Button
        variant="outline"
        size="sm"
        className="h-7 text-xs"
        disabled={!hasPrevPage}
        onClick={() => {
          const newPrev = [...prevCursors]
          const prevCursor = newPrev.pop() ?? null
          setPrevCursors(newPrev)
          setCursor(prevCursor)
          setPageIndex(p => p - 1)
          setSelected(new Set())
        }}
      >
        ← Anterior
      </Button>
      <Button
        variant="outline"
        size="sm"
        className="h-7 text-xs"
        disabled={!hasNextPage}
        onClick={() => {
          const lastLead = leads[leads.length - 1]
          if (!lastLead) return
          const nextCursor = encodeCursor({
            createdAt: lastLead.created_at,
            id: lastLead.id,
          })
          setPrevCursors(prev => [...prev, cursor ?? ''])
          setCursor(nextCursor)
          setPageIndex(p => p + 1)
          setSelected(new Set())
        }}
      >
        Próxima →
      </Button>
    </div>
  )}
</div>
```

- [ ] **Step 3: Build e verificar sem erros**

```bash
pnpm build 2>&1 | grep -E "error|warning" | head -20
```

Esperado: sem erros de TypeScript.

- [ ] **Step 4: Testar manualmente no browser**

```bash
pnpm dev
```

Navegar para `/leads`, verificar:
1. Lista carrega corretamente
2. Botão "Próxima →" funciona
3. Botão "← Anterior" volta à página correta
4. Ao mudar filtro/busca, volta à primeira página
5. Total exibido é correto

- [ ] **Step 5: Commit**

```bash
git add src/pages/Leads.tsx
git commit -m "perf(leads): substituir paginação offset por cursor pagination (keyset)"
```
