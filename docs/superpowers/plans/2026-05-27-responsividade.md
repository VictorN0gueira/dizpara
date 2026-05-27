# Responsividade Completa — DizPara

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tornar landing page e app autenticado totalmente responsivos para mobile (< 768px), tablet (768–1023px) e desktop (≥ 1024px) sem quebrar funcionalidades existentes.

**Architecture:** Tailwind CSS breakpoints nativos. Dois novos componentes (`BottomNav`, `MobileDrawer`). AppLayout e Sidebar recebem classes responsivas. Cada página recebe ajuste pontual. Sem nova dependência.

**Tech Stack:** React + Tailwind CSS + shadcn/ui + @phosphor-icons/react (todos já instalados)

---

## Mapa de Arquivos

| Arquivo | Ação |
|---|---|
| `src/components/layout/BottomNav.tsx` | Criar — barra de navegação inferior mobile |
| `src/components/layout/MobileDrawer.tsx` | Criar — Sheet "Mais" com itens secundários |
| `src/components/layout/AppLayout.tsx` | Modificar — `pb-16 md:pb-0` no `<main>` |
| `src/components/layout/Sidebar.tsx` | Modificar — `hidden md:flex`, icon-only tablet |
| `src/pages/Leads.tsx` | Modificar — card view < 768px |
| `src/pages/Pipeline.tsx` | Modificar — tab view < 1024px, remover redirect mobile |
| `src/pages/Campaigns.tsx` | Modificar — card view < 768px |
| `src/pages/Dashboard.tsx` | Verificar/ajustar grid responsivo |
| `src/pages/Landing.tsx` | Modificar — navbar, hero, features, pricing |
| `src/pages/Settings.tsx` | Modificar — grid-cols-1 mobile |
| `src/pages/Connections.tsx` | Modificar — 1 coluna mobile |
| `src/pages/Billing.tsx` | Verificar planos empilhados |
| `src/components/features/leads/LeadDetailModal.tsx` | Modificar — max-h-[90dvh] |
| `src/components/features/leads/LeadFormModal.tsx` | Modificar — max-h-[90dvh] |
| `src/components/features/campaigns/CampaignCreateModal.tsx` | Modificar — max-h-[90dvh] |
| `src/index.css` | Adicionar — overflow-x: hidden no body |

---

## Task 1: BottomNav component

**Files:**
- Create: `src/components/layout/BottomNav.tsx`

- [ ] **Step 1: Criar o componente**

```tsx
import { NavLink, useNavigate } from 'react-router-dom'
import { ChartBar, Users, Kanban, MegaphoneSimple, List } from '@phosphor-icons/react'
import { cn } from '@/lib/utils'

interface BottomNavProps {
  onMoreClick: () => void
}

const mainItems = [
  { label: 'Dashboard', href: '/dashboard', icon: ChartBar },
  { label: 'Leads',     href: '/leads',     icon: Users },
  { label: 'Pipeline',  href: '/pipeline',  icon: Kanban },
  { label: 'Campanhas', href: '/campaigns', icon: MegaphoneSimple },
]

export function BottomNav({ onMoreClick }: BottomNavProps) {
  return (
    <nav className="fixed bottom-0 left-0 right-0 z-40 md:hidden bg-white dark:bg-zinc-950 border-t border-zinc-200 dark:border-zinc-800 flex items-stretch h-16">
      {mainItems.map((item) => (
        <NavLink
          key={item.href}
          to={item.href}
          className={({ isActive }) => cn(
            'flex-1 flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition-colors min-h-0',
            isActive
              ? 'text-brand-cyan bg-brand-cyan/10'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {({ isActive }) => (
            <>
              <item.icon size={22} weight={isActive ? 'fill' : 'regular'} />
              <span>{item.label}</span>
            </>
          )}
        </NavLink>
      ))}
      <button
        onClick={onMoreClick}
        className="flex-1 flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold text-muted-foreground hover:text-foreground transition-colors"
      >
        <List size={22} />
        <span>Mais</span>
      </button>
    </nav>
  )
}
```

- [ ] **Step 2: Verificar que compila sem erro**

```bash
npx tsc --noEmit 2>&1 | head -20
```

Esperado: sem erros no novo arquivo.

---

## Task 2: MobileDrawer component

**Files:**
- Create: `src/components/layout/MobileDrawer.tsx`

- [ ] **Step 1: Criar o componente**

```tsx
import { NavLink, useNavigate } from 'react-router-dom'
import {
  Robot, CalendarBlank, UsersThree, Funnel, FileText,
  PlugsConnected, CreditCard, Gear, SignOut,
} from '@phosphor-icons/react'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { cn } from '@/lib/utils'

interface MobileDrawerProps {
  open: boolean
  onClose: () => void
}

const secondaryItems = [
  { label: 'Automações',  href: '/automations',  icon: Robot },
  { label: 'Calendário',  href: '/calendar',     icon: CalendarBlank },
  { label: 'Grupos',      href: '/groups',       icon: UsersThree },
  { label: 'Smart Lists', href: '/smart-lists',  icon: Funnel },
  { label: 'Formulários', href: '/forms',        icon: FileText },
  { label: 'Conexões',    href: '/connections',  icon: PlugsConnected },
  { label: 'Planos',      href: '/billing',      icon: CreditCard },
  { label: 'Config.',     href: '/settings',     icon: Gear },
]

export function MobileDrawer({ open, onClose }: MobileDrawerProps) {
  const { user } = useAuth()
  const navigate = useNavigate()

  async function handleSignOut() {
    onClose()
    await supabase.auth.signOut()
    navigate('/login')
  }

  const displayName = (user?.user_metadata?.name as string | undefined) ?? user?.email ?? ''
  const initials = displayName
    .split(' ')
    .slice(0, 2)
    .map((n: string) => n[0])
    .join('')
    .toUpperCase()

  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()}>
      <SheetContent side="bottom" className="h-auto max-h-[80dvh] rounded-t-2xl">
        <SheetHeader className="sr-only">
          <SheetTitle>Menu</SheetTitle>
        </SheetHeader>
        <div className="pt-2 pb-safe">
          <div className="grid grid-cols-4 gap-2 mb-4">
            {secondaryItems.map((item) => (
              <NavLink
                key={item.href}
                to={item.href}
                onClick={onClose}
                className={({ isActive }) => cn(
                  'flex flex-col items-center gap-1.5 py-3 px-1 rounded-xl text-[11px] font-semibold transition-colors',
                  isActive
                    ? 'bg-brand-cyan/10 text-brand-cyan'
                    : 'text-muted-foreground hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-foreground',
                )}
              >
                {({ isActive }) => (
                  <>
                    <item.icon size={22} weight={isActive ? 'fill' : 'regular'} />
                    <span className="text-center leading-tight">{item.label}</span>
                  </>
                )}
              </NavLink>
            ))}
          </div>

          <div className="border-t border-zinc-100 dark:border-zinc-800 pt-3 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-full bg-gradient-to-br from-brand-navy to-brand-blue flex items-center justify-center text-white text-xs font-bold flex-shrink-0">
                {initials}
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold truncate max-w-[180px]">{displayName}</p>
                <p className="text-xs text-muted-foreground truncate max-w-[180px]">{user?.email}</p>
              </div>
            </div>
            <button
              onClick={handleSignOut}
              className="flex items-center gap-1.5 text-sm text-red-500 hover:text-red-600 font-semibold px-3 py-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors flex-shrink-0"
            >
              <SignOut size={16} />
              Sair
            </button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}
```

- [ ] **Step 2: Verificar que compila**

```bash
npx tsc --noEmit 2>&1 | head -20
```

Esperado: sem erros.

---

## Task 3: AppLayout + Sidebar responsivos

**Files:**
- Modify: `src/components/layout/AppLayout.tsx`
- Modify: `src/components/layout/Sidebar.tsx`

- [ ] **Step 1: Modificar AppLayout — importar novos componentes e adicionar pb-16**

Em `src/components/layout/AppLayout.tsx`, substituir o conteúdo inteiro por:

```tsx
import { useState } from 'react'
import { Outlet, Navigate, Link, useLocation } from 'react-router-dom'
import { WarningCircle, Shield } from '@phosphor-icons/react'
import Sidebar from './Sidebar'
import Header from './Header'
import { BottomNav } from './BottomNav'
import { MobileDrawer } from './MobileDrawer'
import { SuspendedScreen } from './SuspendedScreen'
import { MouseGlow } from '@/components/fx/MouseGlow'
import { useOrg } from '@/contexts/OrgContext'

export default function AppLayout() {
  const { org, needsPlan, isInGrace, isOverdue, graceDaysLeft, loading } = useOrg()
  const location = useLocation()
  const isAdminRoute = location.pathname.startsWith('/admin')
  const [drawerOpen, setDrawerOpen] = useState(false)

  if (loading) {
    return (
      <div className="flex h-screen bg-white dark:bg-zinc-950 overflow-hidden">
        <Sidebar />
        <div className="flex-1 flex flex-col min-w-0">
          <Header />
          <main className="flex-1 overflow-y-auto scrollbar-thin bg-zinc-50 dark:bg-zinc-900 flex items-center justify-center pb-16 md:pb-0">
            <div className="w-7 h-7 border-2 border-brand-blue border-t-transparent rounded-full animate-spin" />
          </main>
        </div>
        <BottomNav onMoreClick={() => setDrawerOpen(true)} />
        <MobileDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />
      </div>
    )
  }

  if (org?.suspended_at) {
    return <SuspendedScreen reason={org.suspended_reason} />
  }

  if (needsPlan && location.pathname !== '/billing') {
    return <Navigate to="/billing?welcome=true" replace />
  }

  if (isOverdue && location.pathname !== '/billing') {
    return <Navigate to="/billing?overdue=true" replace />
  }

  return (
    <div className="flex h-screen bg-white dark:bg-zinc-950 overflow-hidden">
      <MouseGlow color="rgba(0, 139, 254, 0.07)" size={720} intensity={1} />
      <Sidebar />
      <div className="flex-1 flex flex-col min-w-0">
        <Header />

        {isAdminRoute && (
          <div className="flex items-center gap-2 px-5 py-2 bg-purple-500/10 dark:bg-purple-500/15 border-b border-purple-500/30 flex-shrink-0">
            <Shield size={14} weight="fill" className="text-purple-500 dark:text-purple-400 flex-shrink-0" />
            <p className="text-xs text-purple-700 dark:text-purple-300 font-medium">
              Modo Admin — você está visualizando e editando dados de TODA a plataforma. Aja com cuidado.
            </p>
          </div>
        )}

        {isInGrace && (
          <div className="flex items-center gap-3 px-5 py-2.5 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-800 flex-shrink-0">
            <WarningCircle size={16} weight="fill" className="text-amber-500 flex-shrink-0" />
            <p className="text-sm text-amber-800 dark:text-amber-300 font-medium">
              Pagamento pendente — seu acesso será suspenso em{' '}
              <strong>{graceDaysLeft} {graceDaysLeft === 1 ? 'dia' : 'dias'}</strong>.{' '}
              <Link to="/billing" className="underline underline-offset-2 hover:text-amber-900 dark:hover:text-amber-200 transition-colors">
                Regularizar agora
              </Link>
            </p>
          </div>
        )}

        <main className={[
          'flex-1 bg-zinc-50 dark:bg-zinc-900 pb-16 md:pb-0',
          location.pathname === '/pipeline' ? 'overflow-hidden' : 'overflow-y-auto scrollbar-thin',
        ].join(' ')}>
          {location.pathname === '/pipeline' ? (
            <div className="h-full">
              <Outlet />
            </div>
          ) : (
            <div className="p-5 md:p-7 max-w-screen-2xl mx-auto animate-fade-in">
              <Outlet />
            </div>
          )}
        </main>
      </div>

      <BottomNav onMoreClick={() => setDrawerOpen(true)} />
      <MobileDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />
    </div>
  )
}
```

- [ ] **Step 2: Modificar Sidebar — esconder em mobile, icon-only em tablet**

Em `src/components/layout/Sidebar.tsx`, alterar o elemento `<aside>` de:
```tsx
<aside
  className={cn(
    'relative flex flex-col bg-white dark:bg-zinc-950 border-r border-zinc-200 dark:border-zinc-800 transition-all duration-300 ease-in-out select-none flex-shrink-0',
    collapsed ? 'w-[64px]' : 'w-[220px]',
  )}
>
```
Para:
```tsx
<aside
  className={cn(
    'relative flex-col bg-white dark:bg-zinc-950 border-r border-zinc-200 dark:border-zinc-800 transition-all duration-300 ease-in-out select-none flex-shrink-0',
    'hidden md:flex',
    collapsed ? 'w-[64px]' : 'w-[220px]',
  )}
>
```

- [ ] **Step 3: Verificar compilação**

```bash
npx tsc --noEmit 2>&1 | head -30
```

Esperado: sem erros de tipo nos arquivos modificados.

- [ ] **Step 4: Commit**

```bash
git add src/components/layout/BottomNav.tsx src/components/layout/MobileDrawer.tsx src/components/layout/AppLayout.tsx src/components/layout/Sidebar.tsx
git commit -m "feat: layout responsivo — BottomNav, MobileDrawer, Sidebar hidden em mobile"
```

---

## Task 4: Leads — card view no mobile

**Files:**
- Modify: `src/pages/Leads.tsx`

- [ ] **Step 1: Localizar onde a tabela é renderizada em Leads.tsx**

Procurar pelo elemento `<table>` ou a div que envolve a listagem principal. Tipicamente em torno da linha 200+.

```bash
grep -n "<table\|<tbody\|<tr " src/pages/Leads.tsx | head -20
```

- [ ] **Step 2: Criar componente LeadMobileCard inline no início da página**

Logo após os imports, antes do `const COL_MAP`, adicionar:

```tsx
// ── Mobile card ────────────────────────────────────────────────────────────
function getInitials(name: string) {
  return name.split(' ').slice(0, 2).map(n => n[0]).join('').toUpperCase()
}
function scoreColor(score: number | null) {
  if (!score) return 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400'
  if (score >= 80) return 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400'
  if (score >= 50) return 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400'
  return 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400'
}
```

- [ ] **Step 3: Envolver a tabela com `hidden md:block` e adicionar lista de cards para mobile**

Encontrar o elemento que começa a tabela (ex.: `<div className="... overflow-x-auto ...">` ou `<table`). Envolvê-lo com `<div className="hidden md:block">...</div>`.

Logo antes desse wrapper, adicionar a lista mobile:

```tsx
{/* Mobile: cards */}
<div className="md:hidden space-y-2">
  {leads.map((lead) => (
    <button
      key={lead.id}
      onClick={() => setViewingLead(lead)}
      className="w-full text-left bg-card border rounded-xl px-4 py-3 flex items-center gap-3 hover:shadow-sm transition-shadow"
    >
      <div
        className="w-9 h-9 rounded-full flex items-center justify-center text-white text-xs font-bold flex-shrink-0"
        style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
      >
        {getInitials(lead.name)}
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-2 mb-0.5">
          <span className="font-semibold text-sm truncate">{lead.name}</span>
          {lead.lead_score != null && (
            <span className={`text-xs font-bold px-2 py-0.5 rounded-full flex-shrink-0 ${scoreColor(lead.lead_score)}`}>
              {lead.lead_score}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground truncate">{lead.phone ?? lead.email ?? '—'}</span>
          {lead.status && (
            <span className="text-xs font-medium text-muted-foreground flex-shrink-0">· {lead.status}</span>
          )}
        </div>
      </div>
    </button>
  ))}
  {leads.length === 0 && (
    <p className="text-center text-muted-foreground text-sm py-10">Nenhum lead encontrado.</p>
  )}
</div>
```

> **Nota:** `leads` é o array já filtrado/paginado que alimenta a tabela. Se a variável tiver outro nome (ex.: `filteredLeads`, `rows`), ajustar conforme o código.

- [ ] **Step 4: Verificar compilação**

```bash
npx tsc --noEmit 2>&1 | head -30
```

- [ ] **Step 5: Commit**

```bash
git add src/pages/Leads.tsx
git commit -m "feat: leads — card view em mobile"
```

---

## Task 5: Pipeline — tab view no mobile

**Files:**
- Modify: `src/pages/Pipeline.tsx`

- [ ] **Step 1: Remover o redirect mobile e criar estado da aba ativa**

Em `src/pages/Pipeline.tsx`, remover o bloco:
```tsx
// Mobile redirect
useEffect(() => {
  if (window.innerWidth < 768) navigate('/leads', { replace: true })
}, [navigate])
```

Adicionar estado de aba junto aos outros states (linha ~36):
```tsx
const [activeTab, setActiveTab] = useState<LeadStatus>('novo')
```

- [ ] **Step 2: Adicionar importações necessárias**

Garantir que os seguintes ícones e tipos estejam importados. Adicionar ao bloco de imports existente:
```tsx
import { ArrowLeft, ArrowRight as ArrowRightIcon } from '@phosphor-icons/react'
```
(verificar se já existem antes de adicionar)

- [ ] **Step 3: Adicionar a view mobile por tabs no JSX**

No return do componente `Pipeline`, após o bloco de filtros (search, CustomSelect), adicionar:

```tsx
{/* Mobile: tabs por coluna (< 1024px) */}
<div className="lg:hidden flex flex-col h-full">
  {/* Tabs */}
  <div className="flex gap-1 overflow-x-auto px-4 py-2 border-b border-zinc-200 dark:border-zinc-800 flex-shrink-0 scrollbar-none">
    {stages.map((stage) => {
      const isActive = activeTab === stage.status
      return (
        <button
          key={stage.status}
          onClick={() => setActiveTab(stage.status)}
          className={cn(
            'flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors flex-shrink-0',
            isActive
              ? 'text-white'
              : 'bg-zinc-100 dark:bg-zinc-800 text-muted-foreground hover:text-foreground',
          )}
          style={isActive ? { backgroundColor: stage.color } : undefined}
        >
          <span style={{ color: isActive ? 'white' : stage.color }}>●</span>
          {stage.label}
        </button>
      )
    })}
  </div>

  {/* Conteúdo da coluna ativa */}
  <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2">
    {/* leads da coluna ativa virão do KanbanColumn — aqui renderizamos diretamente */}
    <MobilePipelineColumn
      stage={stages.find(s => s.status === activeTab)!}
      stages={stages}
      orgId={org!.id}
      search={debouncedSearch}
      tagFilter={tagFilter}
      minScore={Number(minScore)}
      onCardClick={setViewingLead}
      onAddLead={setNewLeadStatus}
      onMove={(lead, newStatus) => moveLead(lead, newStatus)}
    />
  </div>
</div>

{/* Desktop: kanban horizontal (≥ 1024px) */}
<div className="hidden lg:block h-full">
  <KanbanBoard ... />  {/* deixar o JSX original do KanbanBoard aqui */}
</div>
```

- [ ] **Step 4: Criar componente MobilePipelineColumn no mesmo arquivo**

Antes do `export default function Pipeline()`, adicionar:

```tsx
interface MobilePipelineColumnProps {
  stage: PipelineStage
  stages: PipelineStage[]
  orgId: string
  search: string
  tagFilter: string
  minScore: number
  onCardClick: (lead: DbLead) => void
  onAddLead: (status: LeadStatus) => void
  onMove: (lead: DbLead, newStatus: LeadStatus) => void
}

function MobilePipelineColumn({
  stage, stages, orgId, search, tagFilter, minScore,
  onCardClick, onAddLead, onMove,
}: MobilePipelineColumnProps) {
  const { data } = useQuery<{ pages: Array<{ data: DbLead[] }> }>({
    queryKey: ['pipeline', orgId, stage.status, search, tagFilter, minScore],
    queryFn: async () => {
      let q = supabase
        .from('leads')
        .select('*')
        .eq('org_id', orgId)
        .eq('status', stage.status)
        .order('created_at', { ascending: false })
        .limit(50)
      if (search) q = q.ilike('name', `%${search}%`)
      if (tagFilter !== 'all') q = q.contains('tags', [tagFilter])
      if (minScore > 0) q = q.gte('lead_score', minScore)
      const { data, error } = await q
      if (error) throw error
      return { pages: [{ data: data ?? [] }] }
    },
    enabled: !!orgId,
  })

  const leads = data?.pages[0]?.data ?? []
  const prevStage = stages.find(s => s.position === stage.position - 1)
  const nextStage = stages.find(s => s.position === stage.position + 1)

  return (
    <>
      {leads.map((lead) => (
        <div
          key={lead.id}
          className="bg-card border rounded-xl p-4 shadow-sm"
        >
          <div className="flex items-start justify-between gap-2 mb-2">
            <button
              onClick={() => onCardClick(lead)}
              className="font-semibold text-sm text-left hover:text-brand-blue transition-colors"
            >
              {lead.name}
            </button>
            {lead.lead_score != null && (
              <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300 flex-shrink-0">
                {lead.lead_score}
              </span>
            )}
          </div>
          {lead.phone && (
            <p className="text-xs text-muted-foreground mb-3">{lead.phone}</p>
          )}
          <div className="flex gap-2">
            {prevStage && (
              <button
                onClick={() => onMove(lead, prevStage.status)}
                className="flex-1 flex items-center justify-center gap-1 text-xs font-semibold py-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors"
              >
                ← {prevStage.label}
              </button>
            )}
            {nextStage && (
              <button
                onClick={() => onMove(lead, nextStage.status)}
                className="flex-1 flex items-center justify-center gap-1 text-xs font-semibold py-1.5 rounded-lg bg-green-100 dark:bg-green-950/40 text-green-700 dark:text-green-400 hover:bg-green-200 dark:hover:bg-green-950/60 transition-colors"
              >
                {nextStage.label} →
              </button>
            )}
          </div>
        </div>
      ))}
      <button
        onClick={() => onAddLead(stage.status)}
        className="w-full border border-dashed border-zinc-300 dark:border-zinc-700 rounded-xl py-3 text-sm text-muted-foreground hover:border-brand-cyan hover:text-brand-cyan transition-colors"
      >
        + Adicionar lead
      </button>
    </>
  )
}
```

- [ ] **Step 5: Criar função moveLead**

No corpo do componente `Pipeline`, após os `useState`, adicionar:

```tsx
const moveLead = useCallback(async (lead: DbLead, newStatus: LeadStatus) => {
  await supabase.from('leads').update({ status: newStatus }).eq('id', lead.id)
  invalidateLeads(qc, org!.id)
  qc.invalidateQueries({ queryKey: ['pipeline', org!.id] })
}, [org, qc])
```

Certificar que `useCallback` está importado de `'react'` e `invalidateLeads` de `'@/lib/invalidate'`.

- [ ] **Step 6: Adaptar o JSX do KanbanBoard para ficar dentro do wrapper `hidden lg:block`**

O JSX original do `KanbanBoard` no return deve ficar envolto no div `hidden lg:block`. O fragmento de filtros (search bar, dropdowns) deve estar FORA desse wrapper, visível em todos os tamanhos.

- [ ] **Step 7: Verificar compilação**

```bash
npx tsc --noEmit 2>&1 | head -30
```

- [ ] **Step 8: Commit**

```bash
git add src/pages/Pipeline.tsx
git commit -m "feat: pipeline — tab view em mobile/tablet, remove redirect"
```

---

## Task 6: Campanhas — card view no mobile

**Files:**
- Modify: `src/pages/Campaigns.tsx`

- [ ] **Step 1: Localizar onde a tabela/lista é renderizada**

```bash
grep -n "<table\|\.map.*campaign\|CampaignRow" src/pages/Campaigns.tsx | head -20
```

- [ ] **Step 2: Adicionar lista de cards mobile**

Antes da tabela (que deve receber `hidden md:block`), adicionar:

```tsx
{/* Mobile: cards */}
<div className="md:hidden space-y-3">
  {campaigns.map((campaign) => {
    const sc = statusConfig[campaign.status]
    return (
      <Link
        key={campaign.id}
        to={`/campaigns/${campaign.id}`}
        className="block bg-card border rounded-xl p-4 hover:shadow-sm transition-shadow"
      >
        <div className="flex items-start justify-between gap-2 mb-2">
          <span className="font-semibold text-sm line-clamp-2">{campaign.name}</span>
          <span className={`text-xs font-semibold px-2 py-0.5 rounded-full flex-shrink-0 ${sc.bg} ${sc.text}`}>
            <span className={`inline-block w-1.5 h-1.5 rounded-full mr-1 ${sc.dot}`} />
            {sc.label}
          </span>
        </div>
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          {campaign.channel === 'whatsapp' ? (
            <span className="flex items-center gap-1">
              <WhatsappLogo size={12} className="text-green-500" /> WhatsApp
            </span>
          ) : (
            <span className="flex items-center gap-1">
              <EnvelopeSimple size={12} className="text-brand-blue" /> Email
            </span>
          )}
          {campaign.sent_count != null && (
            <span>{formatNumber(campaign.sent_count)} enviados</span>
          )}
        </div>
      </Link>
    )
  })}
  {campaigns.length === 0 && (
    <p className="text-center text-muted-foreground text-sm py-10">Nenhuma campanha encontrada.</p>
  )}
</div>
```

> **Nota:** Ajustar `campaigns` para a variável real que alimenta a lista (pode ser `data`, `filteredCampaigns`, etc.).

- [ ] **Step 3: Verificar compilação e commit**

```bash
npx tsc --noEmit 2>&1 | head -20
git add src/pages/Campaigns.tsx
git commit -m "feat: campanhas — card view em mobile"
```

---

## Task 7: Dashboard — verificar grid responsivo

**Files:**
- Modify: `src/pages/Dashboard.tsx` (apenas se necessário)

- [ ] **Step 1: Verificar o grid de stat cards**

O Dashboard já tem `grid-cols-2 lg:grid-cols-4` — já responsivo. Verificar se gráficos usam `ResponsiveContainer`:

```bash
grep -n "ResponsiveContainer\|width=.*%\|width={" src/pages/Dashboard.tsx | head -20
```

- [ ] **Step 2: Garantir que botões de ação ficam em coluna no mobile**

A linha dos botões "Capturar leads" e "Nova campanha" já usa `flex items-center gap-2`. Em mobile ficam lado a lado — ok pois são curtos. Verificar se cabem em 375px. Se necessário, adicionar `flex-wrap`.

A linha atual:
```tsx
<div className="flex items-center gap-2">
```
Pode ficar como está — os botões cabem.

- [ ] **Step 3: Ajustar padding do container de gráficos se necessário**

Os gráficos usam `ResponsiveContainer` — já correto. Verificar se o container pai tem `min-w-0`:

Nos cards que contêm gráficos, verificar se existe `overflow-hidden` ou `min-w-0`. Se não, adicionar ao div do card:
```tsx
<div className="bg-card border rounded-xl p-5 min-w-0">
```

- [ ] **Step 4: Commit se houve mudanças**

```bash
git add src/pages/Dashboard.tsx
git commit -m "fix: dashboard — overflow em cards de gráfico"
```

---

## Task 8: Modais responsivos (global)

**Files:**
- Modify: `src/components/features/leads/LeadDetailModal.tsx`
- Modify: `src/components/features/leads/LeadFormModal.tsx`
- Modify: `src/components/features/campaigns/CampaignCreateModal.tsx`

- [ ] **Step 1: Aplicar classes responsivas ao LeadDetailModal**

```bash
grep -n "DialogContent" src/components/features/leads/LeadDetailModal.tsx | head -5
```

No `<DialogContent>` do LeadDetailModal, adicionar/substituir className:

```tsx
<DialogContent className="max-h-[90dvh] overflow-y-auto w-[calc(100%-2rem)] sm:w-full p-4 sm:p-6">
```

- [ ] **Step 2: Aplicar ao LeadFormModal**

```bash
grep -n "DialogContent" src/components/features/leads/LeadFormModal.tsx | head -5
```

```tsx
<DialogContent className="max-h-[90dvh] overflow-y-auto w-[calc(100%-2rem)] sm:w-full p-4 sm:p-6">
```

- [ ] **Step 3: Aplicar ao CampaignCreateModal**

```bash
grep -n "DialogContent" src/components/features/campaigns/CampaignCreateModal.tsx | head -5
```

```tsx
<DialogContent className="max-h-[90dvh] overflow-y-auto w-[calc(100%-2rem)] sm:w-full p-4 sm:p-6">
```

- [ ] **Step 4: Verificar outros modais**

```bash
grep -rn "DialogContent" src/components/features/ --include="*.tsx" | grep -v ".test." | head -20
```

Para cada `DialogContent` encontrado, verificar se já tem `max-h` e `overflow-y-auto`. Se não tiver, adicionar.

- [ ] **Step 5: Commit**

```bash
git add src/components/features/leads/LeadDetailModal.tsx src/components/features/leads/LeadFormModal.tsx src/components/features/campaigns/CampaignCreateModal.tsx
git commit -m "fix: modais — max-h-[90dvh] e padding responsivo"
```

---

## Task 9: Landing page responsiva

**Files:**
- Modify: `src/pages/Landing.tsx`

- [ ] **Step 1: Navbar mobile — esconder links e simplificar**

Localizar o `<nav>` ou `<header>` da landing:

```bash
grep -n "<nav\|<header\|navbar\|Navbar" src/pages/Landing.tsx | head -10
```

Na barra de navegação, localizar os links de navegação (Recursos, Preços, Blog) e adicionar `hidden md:flex` neles. Os botões "Entrar" e "Começar grátis" permanecem visíveis em todos os tamanhos.

Exemplo de como fica o header:
```tsx
{/* Links de nav — visíveis só em md+ */}
<div className="hidden md:flex items-center gap-6">
  <a href="#features" className="text-sm ...">Recursos</a>
  <a href="#pricing" className="text-sm ...">Preços</a>
  <a href="#" className="text-sm ...">Blog</a>
</div>

{/* CTAs — sempre visíveis */}
<div className="flex items-center gap-2 md:gap-3">
  <Link to="/login" className="text-sm ...">Entrar</Link>
  <Link to="/register" className="... text-xs md:text-sm px-3 md:px-4">Começar grátis →</Link>
</div>
```

- [ ] **Step 2: Hero — centralizar em mobile**

Localizar a seção hero. O texto principal e os CTAs devem ser centrados em mobile:

```tsx
{/* Texto hero */}
<div className="text-center md:text-left">
  <h1 className="...">...</h1>
  <p className="...">...</p>
</div>

{/* CTAs hero */}
<div className="flex flex-col sm:flex-row items-center gap-3 justify-center md:justify-start">
  <Link to="/register" className="w-full sm:w-auto ...">Começar grátis</Link>
  <a href="#demo" className="w-full sm:w-auto ...">Ver demo</a>
</div>
```

- [ ] **Step 3: Features grid — responsivo**

Localizar o grid de features:

```bash
grep -n "grid.*col\|features.map" src/pages/Landing.tsx | head -10
```

Cards principais (4 primeiros):
```tsx
<div className="grid grid-cols-1 md:grid-cols-2 gap-6">
  {features.slice(0, 4).map(...)}
</div>
```

Chips secundários:
```tsx
<div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
  {features.slice(4).map(...)}
</div>
```

- [ ] **Step 4: Pricing cards — responsivo**

```bash
grep -n "grid.*plan\|pricing\|Pricing\|plano" src/pages/Landing.tsx | head -10
```

```tsx
<div className="grid grid-cols-1 md:grid-cols-3 gap-6">
  {plans.map(...)}
</div>
```

- [ ] **Step 5: KanbanDemo e CampaignAnimation — overflow safe**

```bash
grep -n "KanbanDemo\|CampaignAnimation" src/pages/Landing.tsx | head -5
```

Envolver em:
```tsx
<div className="w-full max-w-full overflow-hidden">
  <KanbanDemo />
</div>
```

- [ ] **Step 6: Footer — grid responsivo**

```bash
grep -n "footer\|Footer\|grid.*col" src/pages/Landing.tsx | tail -20
```

```tsx
<div className="grid grid-cols-2 sm:grid-cols-4 gap-8">
  {/* colunas do footer */}
</div>
```

- [ ] **Step 7: Verificar compilação e commit**

```bash
npx tsc --noEmit 2>&1 | head -20
git add src/pages/Landing.tsx
git commit -m "feat: landing page — navbar, hero, features, pricing responsivos"
```

---

## Task 10: Páginas secundárias

**Files:**
- Modify: `src/pages/Settings.tsx`
- Modify: `src/pages/Connections.tsx`
- Modify: `src/pages/Billing.tsx` (verificar)

- [ ] **Step 1: Settings — grid responsivo**

```bash
grep -n "grid\|grid-cols" src/pages/Settings.tsx | head -20
```

Qualquer `grid-cols-2` que divida campos de formulário deve virar `grid-cols-1 md:grid-cols-2`.

- [ ] **Step 2: Connections — 1 coluna em mobile**

```bash
grep -n "grid\|grid-cols" src/pages/Connections.tsx | head -20
```

Grids de cards de integração: `grid-cols-1 sm:grid-cols-2 lg:grid-cols-3`.

- [ ] **Step 3: Billing — verificar planos**

```bash
grep -n "grid\|grid-cols\|plan" src/pages/Billing.tsx | head -20
```

Cards de planos: `grid-cols-1 md:grid-cols-3`.

- [ ] **Step 4: Commit**

```bash
git add src/pages/Settings.tsx src/pages/Connections.tsx src/pages/Billing.tsx
git commit -m "fix: settings, connections, billing — layout responsivo"
```

---

## Task 11: overflow-x e qualidade global

**Files:**
- Modify: `src/index.css`

- [ ] **Step 1: Adicionar overflow-x: hidden no body**

Em `src/index.css`, no bloco do body ou no selector raiz, adicionar:

```css
body {
  overflow-x: hidden;
}
```

Se já existir um bloco `body`, adicionar apenas a propriedade.

- [ ] **Step 2: Garantir que tap targets têm mínimo de 44px**

Verificar BottomNav: o height da nav é `h-16` (64px) e cada item tem `flex-1` com height igual — correto.
Verificar MobileDrawer: itens têm `py-3` — ~12px padding + ícone 22px + texto ~12px ≈ 46px total — correto.

- [ ] **Step 3: Commit final**

```bash
git add src/index.css
git commit -m "fix: overflow-x hidden no body para mobile"
```

---

## Verificação Final

Após todas as tasks:

```bash
npm run build 2>&1 | tail -20
```

Esperado: `built in X.XXs` sem erros de TypeScript.

Testar viewports:
- 375px (iPhone SE) — BottomNav visível, Sidebar oculta, tabelas viram cards
- 768px (iPad) — Sidebar visible icon-only, sem BottomNav
- 1024px (iPad Pro) — Sidebar expandida, Pipeline em tabs
- 1440px (Desktop) — comportamento atual inalterado
