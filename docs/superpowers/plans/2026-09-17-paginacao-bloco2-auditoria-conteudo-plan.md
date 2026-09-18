# Paginação Unificada — Bloco 2 (Auditoria/Conteúdo) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Converter `AdminAudit.tsx`, `AdminBlog.tsx` e `TransactionalSendLogModal.tsx` do padrão "leitura direta de tabela via RLS + `.limit(limit)` crescente + botão Carregar mais" pro padrão único de página numerada (`PaginationControls`) já adotado nos Blocos 0 e 1.

**Architecture:** Nenhuma migration nem RPC — as 3 telas já leem direto da tabela via RLS (`admin_audit_log`, `blog_posts`, `transactional_send_log`), então a conversão é 100% frontend: trocar `useState(PAGE_SIZE)` (limite crescente) por `useState(1)` (`page`), trocar `.limit(limit)` por `.range(offset, offset + PAGE_SIZE - 1)`, e trocar o botão "Carregar mais" pelo componente compartilhado `<PaginationControls />`. `AdminAudit.tsx` tem uma complicação adicional: o botão "Exportar CSV" hoje exporta só as linhas já carregadas na tela (`logs`, que crescia até acumular tudo) — com paginação por página fixa, `logs` nunca mais vai ter mais que `PAGE_SIZE` linhas, então o CSV silenciosamente passaria a exportar sempre só 1 página em vez do recorte filtrado inteiro. Isso regride a funcionalidade adicionada na Fase 30.8 (comentário já no código: "sem isso, Exportar CSV exportava silenciosamente uma fração dos resultados... grave numa tela de auditoria/compliance"). Task 1 desacopla o export de `logs`: uma busca própria, sem paginação de tela, aplicando os mesmos filtros, com um teto de segurança.

**Tech Stack:** React 18 + TypeScript + Vite, TanStack Query, Supabase JS (`@supabase/supabase-js`, RLS via `is_platform_admin()`), Tailwind.

**Referência:** `docs/superpowers/specs/2026-09-17-paginacao-unificada-admin-design.md` (Bloco 2), `src/shared/ui/pagination-controls.tsx` (componente já existente, criado no Bloco 0).

---

### Task 1: `AdminAudit.tsx` — página numerada + correção do Exportar CSV

**Files:**
- Modify: `src/features/admin/AdminAudit.tsx`

**Contexto:** Arquivo inteiro já lido nesta sessão. Estado atual: `limit` (`useState(PAGE_SIZE)`, `PAGE_SIZE = 50`) cresce via `setLimit(l => l + PAGE_SIZE)` no botão "Carregar mais" (linhas 349-363); a query usa `.limit(limit)` (linha 83); `exportCsv()` (linhas 103-135) exporta a variável `logs` (as linhas já carregadas na tela) e mostra um aviso (`toast.warning`) quando `logs.length < totalCount`.

- [x] **Step 1: Trocar `limit` por `page` e a query por `.range()`**

Em `src/features/admin/AdminAudit.tsx`, substituir:

```tsx
  const [limit, setLimit] = useState(PAGE_SIZE)

  // Reseta paginação quando qualquer filtro muda
  useEffect(() => { setLimit(PAGE_SIZE) }, [actionFilter, adminFilter, orgFilter, dateFrom, dateTo])
```

por:

```tsx
  const [page, setPage] = useState(1)

  // Reseta paginação quando qualquer filtro muda
  useEffect(() => { setPage(1) }, [actionFilter, adminFilter, orgFilter, dateFrom, dateTo])
```

E substituir o corpo da query (bloco `useQuery` de `admin-audit`):

```tsx
  const { data: queryResult, isLoading, isFetching } = useQuery<{ logs: AuditRow[]; total: number }>({
    queryKey: ['admin-audit', actionFilter, adminFilter, orgFilter, dateFrom, dateTo, limit],
    queryFn: async () => {
      // Fase 30.8: count:'exact' pra saber se `logs` (a página carregada) é
      // só parte dos resultados filtrados — sem isso, "Exportar CSV" exportava
      // silenciosamente uma fração do total (500 filtrados podiam virar um
      // CSV de 50), grave numa tela de auditoria/compliance.
      let q = supabase.from('admin_audit_log')
        .select('*', { count: 'exact' })
        .order('created_at', { ascending: false })
        .limit(limit)
      if (actionFilter !== 'all') q = q.eq('action', actionFilter)
      if (adminFilter !== 'all') q = q.eq('admin_id', adminFilter)
      if (orgFilter !== 'all') q = q.eq('target_org_id', orgFilter)
      // Parsear como hora local (T00:00:00 sem Z) para evitar deslocamento UTC vs BRT
      if (dateFrom) q = q.gte('created_at', new Date(`${dateFrom}T00:00:00`).toISOString())
      if (dateTo) {
        const end = new Date(`${dateTo}T00:00:00`)
        end.setDate(end.getDate() + 1)
        q = q.lt('created_at', end.toISOString())
      }
      const { data, error, count } = await q
      if (error) throw error
      return { logs: (data ?? []) as AuditRow[], total: count ?? (data ?? []).length }
    },
    placeholderData: prev => prev,
  })
  const logs = queryResult?.logs ?? []
  const totalCount = queryResult?.total ?? 0
```

por (nota: `.select`/filtros/`ORDER BY` idênticos — só a paginação muda de `.limit(limit)` pra `.range(offset, offset + PAGE_SIZE - 1)`, seguindo a convenção do Bloco 2 na spec):

```tsx
  const { data: queryResult, isLoading, isFetching } = useQuery<{ logs: AuditRow[]; total: number }>({
    queryKey: ['admin-audit', actionFilter, adminFilter, orgFilter, dateFrom, dateTo, page],
    queryFn: async () => {
      const offset = (page - 1) * PAGE_SIZE
      let q = supabase.from('admin_audit_log')
        .select('*', { count: 'exact' })
        .order('created_at', { ascending: false })
        .range(offset, offset + PAGE_SIZE - 1)
      if (actionFilter !== 'all') q = q.eq('action', actionFilter)
      if (adminFilter !== 'all') q = q.eq('admin_id', adminFilter)
      if (orgFilter !== 'all') q = q.eq('target_org_id', orgFilter)
      // Parsear como hora local (T00:00:00 sem Z) para evitar deslocamento UTC vs BRT
      if (dateFrom) q = q.gte('created_at', new Date(`${dateFrom}T00:00:00`).toISOString())
      if (dateTo) {
        const end = new Date(`${dateTo}T00:00:00`)
        end.setDate(end.getDate() + 1)
        q = q.lt('created_at', end.toISOString())
      }
      const { data, error, count } = await q
      if (error) throw error
      return { logs: (data ?? []) as AuditRow[], total: count ?? (data ?? []).length }
    },
    placeholderData: prev => prev,
  })
  const logs = queryResult?.logs ?? []
  const totalCount = queryResult?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))
```

- [x] **Step 2: Corrigir `exportCsv()` pra não depender de `logs` (a página atual)**

Adicionar um novo estado `isExporting` logo abaixo de `page`:

```tsx
  const [isExporting, setIsExporting] = useState(false)
```

Substituir a função `exportCsv` inteira (linhas 103-135 do arquivo original) por:

```tsx
  const EXPORT_LIMIT = 5000

  // Desacoplado de `logs` (a página exibida na tela) de propósito -- com
  // paginação por página fixa, `logs` nunca tem mais que PAGE_SIZE linhas, e
  // o CSV desta tela é de compliance/auditoria (precisa do recorte FILTRADO
  // inteiro, não só da página aberta no momento do clique). Busca própria,
  // com os mesmos filtros e ORDER BY, teto de segurança em EXPORT_LIMIT pra
  // não travar o navegador nem baixar um CSV de tamanho descontrolado.
  async function exportCsv() {
    setIsExporting(true)
    try {
      let q = supabase.from('admin_audit_log')
        .select('*', { count: 'exact' })
        .order('created_at', { ascending: false })
        .limit(EXPORT_LIMIT)
      if (actionFilter !== 'all') q = q.eq('action', actionFilter)
      if (adminFilter !== 'all') q = q.eq('admin_id', adminFilter)
      if (orgFilter !== 'all') q = q.eq('target_org_id', orgFilter)
      if (dateFrom) q = q.gte('created_at', new Date(`${dateFrom}T00:00:00`).toISOString())
      if (dateTo) {
        const end = new Date(`${dateTo}T00:00:00`)
        end.setDate(end.getDate() + 1)
        q = q.lt('created_at', end.toISOString())
      }
      const { data, error, count } = await q
      if (error) { toast.error(error.message); return }
      const exportRows = (data ?? []) as AuditRow[]
      if (exportRows.length === 0) {
        toast.warning('Nada para exportar com estes filtros.')
        return
      }
      if ((count ?? 0) > exportRows.length) {
        toast.warning(`Exportando os ${exportRows.length} registros mais recentes de ${count} filtrados — refine os filtros (ex. período) pra exportar tudo.`)
      }

      // Hidrata admin/org pro recorte EXPORTADO -- pode conter linhas de fora
      // da página exibida na tela, então não dá pra reusar adminMap/orgMap
      // (esses só cobrem `logs`, a página atual).
      const exportAdminIds = [...new Set(exportRows.map(l => l.admin_id).filter((x): x is string => !!x))]
      const exportOrgIds = [...new Set(exportRows.map(l => l.target_org_id).filter(Boolean))] as string[]
      const [adminsRes, orgsRes] = await Promise.all([
        exportAdminIds.length > 0
          ? supabase.from('profiles').select('id, name').in('id', exportAdminIds)
          : Promise.resolve({ data: [] as { id: string; name: string }[] }),
        exportOrgIds.length > 0
          ? supabase.from('organizations').select('id, name').in('id', exportOrgIds)
          : Promise.resolve({ data: [] as { id: string; name: string }[] }),
      ])
      const exportAdminMap = new Map((adminsRes.data ?? []).map(p => [p.id, p.name]))
      const exportOrgMap = new Map((orgsRes.data ?? []).map(o => [o.id, o.name]))

      // ip_address omitido do CSV (dado pessoal — LGPD Art. 5º)
      const headers = ['created_at', 'admin_id', 'admin_name', 'action', 'target_org_id', 'target_org_name', 'target_user_id', 'before', 'after', 'metadata']
      const rows = exportRows.map(l => [
        l.created_at,
        l.admin_id,
        exportAdminMap.get(l.admin_id) ?? '',
        l.action,
        l.target_org_id ?? '',
        l.target_org_id ? (exportOrgMap.get(l.target_org_id) ?? '') : '',
        l.target_user_id ?? '',
        l.before ? JSON.stringify(l.before) : '',
        l.after ? JSON.stringify(l.after) : '',
        l.metadata ? JSON.stringify(l.metadata) : '',
      ])
      const csv = [headers, ...rows].map(r =>
        r.map(cell => {
          let s = String(cell ?? '')
          if (/^[=+\-@\t\r]/.test(s)) s = "'" + s
          return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
        }).join(',')
      ).join('\n')
      const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`
      a.click()
      URL.revokeObjectURL(url)
    } finally {
      setIsExporting(false)
    }
  }
```

Atualizar o botão de exportação (dentro do bloco de filtros) de:

```tsx
          <Button size="sm" variant="outline" onClick={exportCsv} disabled={logs.length === 0}>
            <DownloadSimple size={13} /> Exportar CSV
          </Button>
```

para:

```tsx
          <Button size="sm" variant="outline" onClick={exportCsv} disabled={totalCount === 0 || isExporting}>
            {isExporting ? <CircleNotch size={13} className="animate-spin" /> : <DownloadSimple size={13} />} Exportar CSV
          </Button>
```

(`disabled` agora usa `totalCount` em vez de `logs.length` — antes um filtro com resultado só fora da página 1 nunca acontecia porque `logs` sempre continha tudo; com página fixa isso deixaria o botão desabilitado incorretamente em páginas vazias-por-engano, mas `totalCount` reflete o recorte inteiro, então é a checagem correta agora.)

- [x] **Step 3: Trocar o cabeçalho e o bloco de paginação**

Substituir a linha de contagem no cabeçalho:

```tsx
            {logs.length === 0 ? 'Sem registros' : isAtLimit ? `${logs.length}+ ações` : `${logs.length} ação(ões)`}
```

por:

```tsx
            {totalCount === 0 ? 'Sem registros' : `${totalCount} ação${totalCount !== 1 ? 'ões' : ''}`}
```

Remover a linha `const isAtLimit = logs.length >= limit` (não é mais usada em lugar nenhum — `isAtLimit` só existia pra decidir mostrar "Carregar mais" e o texto "N+").

Substituir o bloco final ("Paginação — carregar mais"):

```tsx
        {/* Paginação — carregar mais */}
        {isAtLimit && (
          <div className="px-5 py-4 border-t flex items-center justify-center gap-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setLimit(l => l + PAGE_SIZE)}
              disabled={isFetching}
            >
              {isFetching ? <CircleNotch size={13} className="animate-spin" /> : null}
              Carregar {PAGE_SIZE} mais
            </Button>
            <span className="text-[11px] text-muted-foreground">{logs.length} exibidos</span>
          </div>
        )}
```

por:

```tsx
        <PaginationControls page={page} totalPages={totalPages} onPageChange={setPage} />
```

- [x] **Step 4: Import do componente compartilhado**

Adicionar ao topo do arquivo:

```tsx
import { PaginationControls } from '@/shared/ui/pagination-controls'
```

- [x] **Step 5: Verificar localmente**

Run: `pnpm build`
Expected: build limpo, sem erro de tipo (confirmar que `isAtLimit` e `limit`/`setLimit` não sobraram referenciados em nenhum lugar — `grep -n "isAtLimit\|setLimit\b" src/features/admin/AdminAudit.tsx` deve retornar vazio).

- [x] **Step 6: Commit**

```bash
git add src/features/admin/AdminAudit.tsx
git commit -m "$(cat <<'EOF'
feat(admin): AdminAudit usa pagina numerada (PaginationControls)

Converte a leitura de admin_audit_log de .limit(limit) crescente +
"Carregar mais" pro padrao unico de pagina numerada (Bloco 2 da
iniciativa de paginacao unificada). Exportar CSV deixa de depender das
linhas ja carregadas na tela (que agora sao sempre so 1 pagina) -- ganha
busca propria com os mesmos filtros, sem paginacao, teto de seguranca em
5000 linhas, preservando a garantia da Fase 30.8 de nunca exportar uma
fracao silenciosa do recorte filtrado.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: `AdminBlog.tsx` — página numerada

**Files:**
- Modify: `src/features/admin/AdminBlog.tsx`

**Contexto:** Arquivo inteiro já lido nesta sessão. `PAGE_SIZE = 10`. Estado `limit` cresce via "Carregar mais" (linhas 207-220); query usa `.limit(limit)` (linha 40). Sem exportação nem hidratação cruzada — mais simples que a Task 1.

- [x] **Step 1: Trocar `limit` por `page` e a query por `.range()`**

Substituir:

```tsx
  const [limit, setLimit] = useState(PAGE_SIZE)
```

por:

```tsx
  const [page, setPage] = useState(1)
```

Substituir o comentário e o `useEffect` de reset:

```tsx
  // Reseta a paginação sempre que um filtro muda -- senão "carregar mais" de
  // uma busca anterior ficaria acumulado indevidamente numa busca nova.
  useEffect(() => { setLimit(PAGE_SIZE) }, [search, statusFilter])
```

por:

```tsx
  // Reseta a paginação sempre que um filtro muda -- senão a página 3 de uma
  // busca anterior ficaria selecionada indevidamente numa busca nova.
  useEffect(() => { setPage(1) }, [search, statusFilter])
```

Substituir o bloco `useQuery`:

```tsx
  const { data: queryResult, isLoading, isFetching } = useQuery<{ posts: DbBlogPost[]; total: number }>({
    queryKey: ['admin-blog-posts', searchTerm, statusFilter, limit],
    queryFn: async () => {
      let q = supabase.from('blog_posts')
        .select('*', { count: 'exact' })
        .order('date', { ascending: false })
        .limit(limit)
      if (searchTerm) q = q.ilike('title', `%${searchTerm}%`)
      if (statusFilter !== 'all') q = q.eq('published', statusFilter === 'published')
      const { data, error, count } = await q
      if (error) throw error
      return { posts: (data ?? []) as DbBlogPost[], total: count ?? (data ?? []).length }
    },
    placeholderData: prev => prev,
  })
  const posts = queryResult?.posts ?? []
  const totalCount = queryResult?.total ?? 0
  const isAtLimit = posts.length >= limit && posts.length < totalCount
```

por:

```tsx
  const { data: queryResult, isLoading, isFetching } = useQuery<{ posts: DbBlogPost[]; total: number }>({
    queryKey: ['admin-blog-posts', searchTerm, statusFilter, page],
    queryFn: async () => {
      const offset = (page - 1) * PAGE_SIZE
      let q = supabase.from('blog_posts')
        .select('*', { count: 'exact' })
        .order('date', { ascending: false })
        .range(offset, offset + PAGE_SIZE - 1)
      if (searchTerm) q = q.ilike('title', `%${searchTerm}%`)
      if (statusFilter !== 'all') q = q.eq('published', statusFilter === 'published')
      const { data, error, count } = await q
      if (error) throw error
      return { posts: (data ?? []) as DbBlogPost[], total: count ?? (data ?? []).length }
    },
    placeholderData: prev => prev,
  })
  const posts = queryResult?.posts ?? []
  const totalCount = queryResult?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))
```

`isFetching` continua usado embaixo (indicador de carregamento) — não remover a desestruturação.

- [x] **Step 2: Trocar o texto do cabeçalho e o bloco de paginação**

Substituir:

```tsx
              {totalCount === 0 ? 'Nenhum post' : isAtLimit ? `${posts.length}+ de ${totalCount} posts` : `${totalCount} post${totalCount !== 1 ? 's' : ''}`}
```

por:

```tsx
              {totalCount === 0 ? 'Nenhum post' : `${totalCount} post${totalCount !== 1 ? 's' : ''}`}
```

Substituir o bloco final de paginação (dentro do `<>` que envolve a lista, dentro de `bg-card border rounded-2xl overflow-hidden`):

```tsx
            {isAtLimit && (
              <div className="px-5 py-4 border-t flex items-center justify-center gap-3">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setLimit(l => l + PAGE_SIZE)}
                  disabled={isFetching}
                >
                  {isFetching ? <CircleNotch size={13} className="animate-spin" /> : null}
                  Carregar {PAGE_SIZE} mais
                </Button>
                <span className="text-[11px] text-muted-foreground">{posts.length} de {totalCount} exibidos</span>
              </div>
            )}
```

por:

```tsx
            <PaginationControls page={page} totalPages={totalPages} onPageChange={setPage} />
```

- [x] **Step 3: Import do componente compartilhado**

Adicionar ao topo do arquivo:

```tsx
import { PaginationControls } from '@/shared/ui/pagination-controls'
```

- [x] **Step 4: Verificar localmente**

Run: `pnpm build`
Expected: build limpo. Confirmar `grep -n "isAtLimit\|setLimit\b" src/features/admin/AdminBlog.tsx` vazio.

- [x] **Step 5: Commit**

```bash
git add src/features/admin/AdminBlog.tsx
git commit -m "$(cat <<'EOF'
feat(admin): AdminBlog usa pagina numerada (PaginationControls)

Converte a leitura de blog_posts de .limit(limit) crescente + "Carregar
mais" pro padrao unico de pagina numerada (Bloco 2 da iniciativa de
paginacao unificada).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: `TransactionalSendLogModal.tsx` — página numerada

**Files:**
- Modify: `src/features/admin/components/TransactionalSendLogModal.tsx`

**Contexto:** Arquivo inteiro já lido nesta sessão. `PAGE_SIZE = 50`. Único ponto de leitura direta de `transactional_send_log` no painel, mesmo padrão de `AdminAudit`/`AdminBlog` (introduzido no bloco "Observabilidade de envios transacionais" desta mesma sessão, já citando `AdminAudit.tsx` como referência de paginação no comentário de topo do arquivo).

- [x] **Step 1: Trocar `limit` por `page` e a query por `.range()`**

Substituir:

```tsx
  const [limit, setLimit] = useState(PAGE_SIZE)

  useEffect(() => { setLimit(PAGE_SIZE) }, [statusFilter])
```

por:

```tsx
  const [page, setPage] = useState(1)

  useEffect(() => { setPage(1) }, [statusFilter])
```

Substituir o bloco `useQuery`:

```tsx
  const { data: queryResult, isLoading, isFetching } = useQuery<{ logs: SendLogRow[]; total: number }>({
    queryKey: ['admin-transactional-send-log', channel, statusFilter, limit],
    queryFn: async () => {
      let q = supabase.from('transactional_send_log')
        .select('id, send_type, org_id, recipient, status, error_message, created_at', { count: 'exact' })
        .eq('channel', channel)
        .order('created_at', { ascending: false })
        .limit(limit)
      if (statusFilter !== 'all') q = q.eq('status', statusFilter)
      const { data, error, count } = await q
      if (error) throw error
      return { logs: (data ?? []) as SendLogRow[], total: count ?? (data ?? []).length }
    },
    placeholderData: prev => prev,
  })
  const logs = queryResult?.logs ?? []
  const totalCount = queryResult?.total ?? 0
```

por:

```tsx
  const { data: queryResult, isLoading, isFetching } = useQuery<{ logs: SendLogRow[]; total: number }>({
    queryKey: ['admin-transactional-send-log', channel, statusFilter, page],
    queryFn: async () => {
      const offset = (page - 1) * PAGE_SIZE
      let q = supabase.from('transactional_send_log')
        .select('id, send_type, org_id, recipient, status, error_message, created_at', { count: 'exact' })
        .eq('channel', channel)
        .order('created_at', { ascending: false })
        .range(offset, offset + PAGE_SIZE - 1)
      if (statusFilter !== 'all') q = q.eq('status', statusFilter)
      const { data, error, count } = await q
      if (error) throw error
      return { logs: (data ?? []) as SendLogRow[], total: count ?? (data ?? []).length }
    },
    placeholderData: prev => prev,
  })
  const logs = queryResult?.logs ?? []
  const totalCount = queryResult?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))
```

`isFetching` segue usado no bloco de paginação — ver Step 2.

- [x] **Step 2: Trocar o bloco final de paginação**

Substituir:

```tsx
        {logs.length < totalCount && (
          <div className="flex justify-center pt-3">
            <Button variant="outline" size="sm" disabled={isFetching} onClick={() => setLimit(l => l + PAGE_SIZE)}>
              {isFetching ? <CircleNotch size={14} className="animate-spin" /> : null}
              Carregar {PAGE_SIZE} mais ({logs.length} de {totalCount})
            </Button>
          </div>
        )}
```

por:

```tsx
        <PaginationControls page={page} totalPages={totalPages} onPageChange={setPage} />
        {isFetching && !isLoading && (
          <div className="pt-2 flex justify-center">
            <CircleNotch size={14} className="animate-spin text-muted-foreground/50" />
          </div>
        )}
```

(mesmo padrão de indicador de "trocando de página" já usado em `InvoiceListModal.tsx` no Bloco 1 — `isFetching && !isLoading` evita mostrar o spinner durante o carregamento inicial, que já tem seu próprio `isLoading` cheio de tela.)

`Button` deixa de ser usado neste arquivo depois desta troca — remover o import `import { Button } from '@/shared/ui/button'` se `grep -n "<Button" src/features/admin/components/TransactionalSendLogModal.tsx` não retornar mais nenhuma ocorrência (conferir no Step 4 antes de remover).

- [x] **Step 3: Import do componente compartilhado**

Adicionar ao topo do arquivo:

```tsx
import { PaginationControls } from '@/shared/ui/pagination-controls'
```

- [x] **Step 4: Verificar localmente**

Run: `grep -n "<Button" src/features/admin/components/TransactionalSendLogModal.tsx`
Expected: vazio (nenhum outro uso de `Button` no arquivo) — se vazio, remover o import não usado de `Button` (regra do projeto: sem import morto).

Run: `pnpm build`
Expected: build limpo, sem warning de import não usado, sem referência sobrando a `limit`/`setLimit`.

- [x] **Step 5: Commit**

```bash
git add src/features/admin/components/TransactionalSendLogModal.tsx
git commit -m "$(cat <<'EOF'
feat(admin): TransactionalSendLogModal usa pagina numerada (PaginationControls)

Converte a leitura de transactional_send_log de .limit(limit) crescente
+ "Carregar mais" pro padrao unico de pagina numerada (Bloco 2 da
iniciativa de paginacao unificada).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Aplicação em produção

**Files:** nenhum arquivo novo — só build, deploy do frontend e verificação.

Este bloco **não tem nenhuma migration nem Edge Function** — as 3 telas já liam direto da tabela via RLS, e `.range()` é só uma forma diferente de paginar a mesma query PostgREST que `.limit()` já fazia. O único artefato que muda em produção é o bundle do frontend.

- [ ] **Step 1: Travar e pedir confirmação explícita do usuário**

Antes de qualquer ação de deploy real, perguntar ao usuário nesta conversa e aguardar confirmação explícita (ex. "pode") antes de prosseguir — mesmo padrão de gate usado nos Blocos 0 e 1 desta mesma iniciativa. Não prosseguir por conta própria.

- [ ] **Step 2: Build local limpo**

Run: `pnpm build`
Expected: build sem erro.

- [ ] **Step 3: Confirmar `git push`**

Run: `git status` e `git log origin/main..HEAD --oneline`
Expected: nenhum commit local pendente de push (Easypanel builda do GitHub, não do working tree local — armadilha já documentada no CLAUDE.md). Se houver commits não empurrados, `git push`.

- [ ] **Step 4: Disparar o deploy do frontend**

Seguir o runbook de deploy já usado nos blocos anteriores desta sessão (webhook do Easypanel), aguardar o container novo (polling em background via script Python, nunca manualmente).

- [ ] **Step 5: Verificar o deploy por conteúdo, não por hash**

Achar os chunks lazy-loaded reais de `AdminAudit`, `AdminBlog` e o chunk que contém `TransactionalSendLogModal` (provavelmente dentro do chunk de `AdminSystem`), buscar o conteúdo publicado e confirmar:
- Ausência da string literal `"Carregar mais"` (ou `Carregar ` seguido do padrão antigo) nos 3 chunks.
- Presença de uma string nova introduzida por esta mudança, por exemplo `"Nada para exportar com estes filtros."` no chunk de `AdminAudit` (string literal nova do código-fonte — nunca confiar em identificador de variável, minificação renomeia).

- [ ] **Step 6: Verificação visual real**

Login real (Playwright ou navegação manual) com as credenciais de admin (`Acessos/DizPara.md`), navegar pra `/admin/auditoria` (ou rota equivalente), `/admin/blog` e abrir o modal de envios transacionais em `/admin/sistema`. Confirmar:
- Cada tela mostra `◄ Página N de M ►` no lugar do antigo "Carregar mais" (quando há mais de 1 página de resultado).
- Trocar de página funciona (clique em `►` avança, dados mudam).
- Em `AdminAudit`, aplicar um filtro e clicar em "Exportar CSV" — confirmar que o arquivo baixado contém linhas além da primeira página exibida na tela (quando o total filtrado for maior que `PAGE_SIZE`), e que nomes de admin/org aparecem corretos mesmo pra linhas fora da página 1 atual.

- [ ] **Step 7: Marcar o plano como concluído**

Marcar todos os checkboxes deste arquivo como `[x]` e commitar:

```bash
git add docs/superpowers/plans/2026-09-17-paginacao-bloco2-auditoria-conteudo-plan.md
git commit -m "$(cat <<'EOF'
docs: marca o Bloco 2 (Auditoria/Conteudo) da paginacao unificada como concluido

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
git push
```
