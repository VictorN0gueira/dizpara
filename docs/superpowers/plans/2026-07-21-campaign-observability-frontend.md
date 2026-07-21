# Observabilidade de Campanhas — Fase 4: Frontend — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Construir a UI que consome a infraestrutura das Fases 1-3 (`campaign_events`, RPC `campaign_error_breakdown`, circuit breaker de e-mail): timeline de eventos em tempo real, 3 gráficos, filtro de erro na lista de destinatários, e badge de saúde no Comparativo.

**Architecture:** Componentes novos e isolados (`CampaignTimeline`, `LazyCampaignCharts`) conectados via pontos de integração mínimos em `CampaignDetail.tsx`/`Campaigns.tsx` — mesmo padrão visual/de dados já estabelecido nesses arquivos (reusar `recipientErrorMeta.tsx`, `LazyCharts.tsx`, o canal Realtime já aberto em `CampaignDetail.tsx`, a query `analyticsData` já existente em `Campaigns.tsx`).

**Tech Stack:** React, TanStack Query, Supabase Realtime, recharts (via lazy import), Tailwind, `@phosphor-icons/react`.

## Global Constraints

- Nunca disparar campanha real para leads reais — o teste funcional (Task 7) usa campanhas/dados de teste no org `1ebf2337-4e4e-4180-839b-3da2a7218f77`, removidos ao final.
- A assinatura Realtime de `campaign_events` deve usar o MESMO canal já aberto em `CampaignDetail.tsx` (`campaign-detail-${id}`, linhas 216-291) — um `.on()` extra, nunca um `supabase.channel()` novo.
- Os 3 gráficos ficam num arquivo lazy-loaded separado (`LazyCampaignCharts.tsx`), nunca no bundle inicial — mesmo padrão de `LazyCharts.tsx` (import dinâmico via `React.lazy`).
- O badge no Comparativo usa a query `analyticsData` já existente em `Campaigns.tsx` (linhas 113-127) — só adicionar `pause_reason` ao `.select()` já existente, sem criar uma query nova.
- Deploy do frontend é via `git push` + "Implantar" no Easypanel (`dizpara-front`) — seguro clicar sem avisar (diferente do serviço `supabase`). Ainda assim, confirmar com o usuário antes do deploy real.

---

### Task 1: Tipo `DbCampaignEvent` + `campaignEventMeta.tsx`

**Files:**
- Modify: `src/types/database.ts`
- Create: `src/lib/campaignEventMeta.tsx`

**Interfaces:**
- Produces: `DbCampaignEvent` (tipo), `getCampaignEventMeta(eventType: string): CampaignEventMeta`, `CampaignEventMeta` (interface). Consumidos pela Task 2 (`CampaignTimeline`).

- [ ] **Step 1: Adicionar o tipo `DbCampaignEvent`**

Leia `src/types/database.ts` para confirmar o estilo de outras interfaces `Db*` (ex: `DbCampaignStep`) e adicione, próximo a elas:

```typescript
export interface DbCampaignEvent {
  id: string
  campaign_id: string
  org_id: string
  step_id: string | null
  event_type: string
  severity: 'info' | 'warning' | 'error' | 'success'
  message: string | null
  metadata: Record<string, unknown>
  created_at: string
}
```

- [ ] **Step 2: Criar `campaignEventMeta.tsx`**

Espelho de `src/lib/recipientErrorMeta.tsx` (mesma estrutura: `label`/`fullLabel`/`Icon`/`tone`, sem `actionHint` pois eventos são histórico, não ações pendentes):

```typescript
import {
  Rocket, CheckCircle, Pause, PauseCircle, ShieldWarning,
  Moon, EyeSlash, WifiSlash, Package, ArrowRight, XCircle,
  SkipForward, Wrench,
} from '@phosphor-icons/react'

export interface CampaignEventMeta {
  label: string
  Icon: React.ElementType
  tone: 'red' | 'orange' | 'amber' | 'zinc' | 'green' | 'blue'
}

const RED = 'red' as const
const ORANGE = 'orange' as const
const AMBER = 'amber' as const
const ZINC = 'zinc' as const
const GREEN = 'green' as const
const BLUE = 'blue' as const

const META: Record<string, CampaignEventMeta> = {
  campaign_started: { label: 'Campanha iniciada', Icon: Rocket, tone: BLUE },
  campaign_completed: { label: 'Campanha concluída', Icon: CheckCircle, tone: GREEN },
  campaign_paused_by_user: { label: 'Pausada pelo usuário', Icon: Pause, tone: ZINC },
  campaign_resumed: { label: 'Retomada', Icon: ArrowRight, tone: BLUE },
  paused_daily_limit: { label: 'Pausada — limite diário', Icon: PauseCircle, tone: AMBER },
  paused_rate_limit: { label: 'Pausada — limite do provedor', Icon: PauseCircle, tone: AMBER },
  paused_no_engagement: { label: 'Pausada — sem engajamento', Icon: EyeSlash, tone: ORANGE },
  paused_error: { label: 'Pausada — erro', Icon: PauseCircle, tone: RED },
  batch_sent: { label: 'Lote enviado', Icon: Package, tone: ZINC },
  rest_pause_scheduled: { label: 'Pausa de descanso agendada', Icon: Moon, tone: ZINC },
  circuit_breaker_tripped: { label: 'Circuit breaker acionado', Icon: ShieldWarning, tone: RED },
  engagement_sentinel_tripped: { label: 'Sentinela de engajamento acionada', Icon: EyeSlash, tone: ORANGE },
  instance_disconnected: { label: 'Instância desconectada', Icon: WifiSlash, tone: RED },
  warmup_limit_hit: { label: 'Limite de aquecimento atingido', Icon: PauseCircle, tone: AMBER },
  hard_bounce_detected: { label: 'Hard bounce detectado', Icon: XCircle, tone: ZINC },
  step_started: { label: 'Passo iniciado', Icon: ArrowRight, tone: BLUE },
  step_completed: { label: 'Passo concluído', Icon: CheckCircle, tone: GREEN },
  step_failed: { label: 'Passo falhou', Icon: XCircle, tone: RED },
  step_skipped: { label: 'Passo pulado', Icon: SkipForward, tone: ZINC },
  watchdog_intervened: { label: 'Reagendada automaticamente', Icon: Wrench, tone: AMBER },
}

const FALLBACK: CampaignEventMeta = { label: 'Evento', Icon: Package, tone: ZINC }

export function getCampaignEventMeta(eventType: string): CampaignEventMeta {
  return META[eventType] ?? FALLBACK
}

export const EVENT_TONE_CLASSES: Record<CampaignEventMeta['tone'], { bg: string; text: string; border: string }> = {
  red: { bg: 'bg-red-50 dark:bg-red-950/30', text: 'text-red-700 dark:text-red-400', border: 'border-red-200 dark:border-red-900' },
  orange: { bg: 'bg-orange-50 dark:bg-orange-950/30', text: 'text-orange-700 dark:text-orange-400', border: 'border-orange-200 dark:border-orange-900' },
  amber: { bg: 'bg-amber-50 dark:bg-amber-950/30', text: 'text-amber-700 dark:text-amber-400', border: 'border-amber-200 dark:border-amber-900' },
  zinc: { bg: 'bg-zinc-100 dark:bg-zinc-800/60', text: 'text-zinc-700 dark:text-zinc-300', border: 'border-zinc-200 dark:border-zinc-800' },
  green: { bg: 'bg-green-50 dark:bg-green-950/30', text: 'text-green-700 dark:text-green-400', border: 'border-green-200 dark:border-green-900' },
  blue: { bg: 'bg-brand-blue/10', text: 'text-brand-blue', border: 'border-brand-blue/30' },
}
```

- [ ] **Step 3: `npx tsc --noEmit`**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

- [ ] **Step 4: Commit**

```bash
git add src/types/database.ts src/lib/campaignEventMeta.tsx
git commit -m "feat(observability): tipo DbCampaignEvent + campaignEventMeta (icones/tons por event_type)"
```

---

### Task 2: `CampaignTimeline.tsx` + integração em `CampaignDetail.tsx` (com Realtime)

**Files:**
- Create: `src/components/campaigns/CampaignTimeline.tsx`
- Modify: `src/pages/CampaignDetail.tsx`

**Interfaces:**
- Consumes: `DbCampaignEvent`, `getCampaignEventMeta`/`EVENT_TONE_CLASSES` (Task 1).
- Produces: componente `CampaignTimeline({ campaignId }: { campaignId: string })`.

- [ ] **Step 1: Criar o componente**

```typescript
// src/components/campaigns/CampaignTimeline.tsx
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ClockCounterClockwise, CaretDown, CaretUp } from '@phosphor-icons/react'
import { supabase } from '@/lib/supabaseClient'
import { getCampaignEventMeta, EVENT_TONE_CLASSES } from '@/lib/campaignEventMeta'
import type { DbCampaignEvent } from '@/types/database'

const COLLAPSED_LIMIT = 10

interface CampaignTimelineProps {
  campaignId: string
}

export function CampaignTimeline({ campaignId }: CampaignTimelineProps) {
  const [expanded, setExpanded] = useState(false)

  const { data: events, isLoading } = useQuery<DbCampaignEvent[]>({
    queryKey: ['campaign-events', campaignId],
    queryFn: async () => {
      const { data } = await supabase
        .from('campaign_events')
        .select('*')
        .eq('campaign_id', campaignId)
        .order('created_at', { ascending: false })
        .limit(200)
      return (data ?? []) as DbCampaignEvent[]
    },
  })

  if (isLoading || !events || events.length === 0) return null

  const visible = expanded ? events : events.slice(0, COLLAPSED_LIMIT)

  return (
    <div className="bg-card border rounded-xl p-4 space-y-3">
      <div className="flex items-center gap-2">
        <div className="w-7 h-7 rounded-lg bg-zinc-100 dark:bg-zinc-800/60 flex items-center justify-center flex-shrink-0">
          <ClockCounterClockwise size={14} className="text-zinc-600 dark:text-zinc-400" weight="fill" />
        </div>
        <h3 className="text-sm font-semibold">Histórico de eventos</h3>
        <span className="text-[11px] text-muted-foreground ml-auto">{events.length} evento{events.length !== 1 ? 's' : ''}</span>
      </div>

      <div className="space-y-1.5">
        {visible.map(evt => {
          const meta = getCampaignEventMeta(evt.event_type)
          const tone = EVENT_TONE_CLASSES[meta.tone]
          return (
            <div key={evt.id} className="flex items-start gap-2.5 px-2 py-1.5">
              <div className={`w-6 h-6 rounded-md ${tone.bg} ${tone.text} border ${tone.border} flex items-center justify-center flex-shrink-0`}>
                <meta.Icon size={12} weight="fill" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`text-xs font-medium ${tone.text}`}>{meta.label}</span>
                  <span className="text-[10px] text-muted-foreground">
                    {new Date(evt.created_at).toLocaleString('pt-BR')}
                  </span>
                </div>
                {evt.message && (
                  <p className="text-[11px] text-muted-foreground mt-0.5">{evt.message}</p>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {events.length > COLLAPSED_LIMIT && (
        <button
          onClick={() => setExpanded(v => !v)}
          className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors mx-auto"
        >
          {expanded ? <>Mostrar menos <CaretUp size={12} /></> : <>Mostrar todos ({events.length}) <CaretDown size={12} /></>}
        </button>
      )}
    </div>
  )
}
```

Confirmar via Read o caminho real de import do client Supabase usado em `CampaignDetail.tsx` (`@/lib/supabaseClient` é uma suposição — ler o import real no topo de `CampaignDetail.tsx` e usar o mesmo caminho aqui).

- [ ] **Step 2: Integrar em `CampaignDetail.tsx`**

Logo depois do bloco `{/* Sequence Steps Timeline */}` (fecha na linha ~1328 com `)}`) e antes do `{/* Banner de progresso em tempo real */}` (linha ~1330), adicione:

```typescript
      <CampaignTimeline campaignId={id!} />

      {/* Banner de progresso em tempo real (somente WhatsApp em andamento) */}
```

(a linha do banner já existe — este step só insere o `<CampaignTimeline />` antes dela; adicionar o import `import { CampaignTimeline } from '@/components/campaigns/CampaignTimeline'` junto aos outros imports de componentes no topo do arquivo)

- [ ] **Step 3: Assinatura Realtime — INSERT em `campaign_events`**

No MESMO `useEffect` do canal `campaign-detail-${id}` (linhas 213-291), adicione um `.on()` extra encadeado aos já existentes (antes do `.subscribe()`):

```typescript
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'campaign_events',
          filter: `campaign_id=eq.${id}`,
        },
        (payload) => {
          qc.setQueryData<DbCampaignEvent[]>(['campaign-events', id], (old) =>
            old ? [payload.new as DbCampaignEvent, ...old] : old
          )
        }
      )
      .subscribe()
```

(o `.subscribe()` já existe no final da cadeia — este step insere o `.on()` novo IMEDIATAMENTE ANTES dele, não depois; adicionar o import de `DbCampaignEvent` ao bloco de imports de tipos já existente no topo do arquivo)

- [ ] **Step 4: `npx tsc --noEmit` e `npm run build`**

Run: `npx tsc --noEmit && npm run build`
Expected: ambos limpos.

- [ ] **Step 5: Commit**

```bash
git add src/components/campaigns/CampaignTimeline.tsx src/pages/CampaignDetail.tsx
git commit -m "feat(observability): CampaignTimeline com assinatura realtime para campaign_events"
```

---

### Task 3: `LazyCampaignCharts.tsx` (3 gráficos) + integração

**Files:**
- Create: `src/components/charts/LazyCampaignCharts.tsx`
- Modify: `src/pages/CampaignDetail.tsx`

**Interfaces:**
- Consumes: eventos `batch_sent` (via query já usada por `CampaignTimeline`, reaproveitada ou reconsultada), RPC `campaign_error_breakdown`, colunas de `campaigns` já carregadas (`sent_count`, `open_count`, `click_count`, `total_recipients`).

- [ ] **Step 1: Criar o arquivo de gráficos lazy**

Mesmo padrão de `LazyCharts.tsx` (recharts importado direto, exportado como componentes nomeados para lazy-import via `React.lazy` no consumidor):

```typescript
// src/components/charts/LazyCampaignCharts.tsx
/**
 * Gráficos de observabilidade de campanha, exportados de forma lazy-importável.
 * Importar via React.lazy() evita que recharts seja incluído no bundle inicial
 * de CampaignDetail.
 */
import {
  AreaChart, Area, BarChart, Bar, XAxis, YAxis, CartesianGrid,
  Tooltip, ResponsiveContainer, Cell,
} from 'recharts'

interface BatchSentChartProps {
  data: { time: string; sent: number; failed: number }[]
}

export function BatchSentChart({ data }: BatchSentChartProps) {
  return (
    <ResponsiveContainer width="100%" height={180}>
      <AreaChart data={data} margin={{ top: 5, right: 5, bottom: 0, left: -25 }}>
        <defs>
          <linearGradient id="gradSent" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#22c55e" stopOpacity={0.25} />
            <stop offset="95%" stopColor="#22c55e" stopOpacity={0} />
          </linearGradient>
          <linearGradient id="gradFailed" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#ef4444" stopOpacity={0.25} />
            <stop offset="95%" stopColor="#ef4444" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
        <XAxis dataKey="time" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} />
        <YAxis tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} allowDecimals={false} />
        <Tooltip contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 10, fontSize: 12 }} />
        <Area type="monotone" dataKey="sent" stroke="#22c55e" strokeWidth={2} fill="url(#gradSent)" name="Enviados" />
        <Area type="monotone" dataKey="failed" stroke="#ef4444" strokeWidth={2} fill="url(#gradFailed)" name="Falhas" />
      </AreaChart>
    </ResponsiveContainer>
  )
}

interface EmailFunnelChartProps {
  data: { stage: string; count: number }[]
}

export function EmailFunnelChart({ data }: EmailFunnelChartProps) {
  return (
    <ResponsiveContainer width="100%" height={160}>
      <BarChart data={data} layout="vertical" margin={{ top: 5, right: 20, bottom: 0, left: 60 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
        <XAxis type="number" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} allowDecimals={false} />
        <YAxis type="category" dataKey="stage" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} width={55} />
        <Tooltip contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 10, fontSize: 12 }} />
        <Bar dataKey="count" radius={[0, 4, 4, 0]}>
          {data.map((_entry, index) => (
            <Cell key={index} fill={`hsl(${210 - index * 20}, 70%, ${55 + index * 5}%)`} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}

interface ErrorBreakdownChartProps {
  data: { label: string; count: number; color: string }[]
}

export function ErrorBreakdownChart({ data }: ErrorBreakdownChartProps) {
  return (
    <ResponsiveContainer width="100%" height={Math.max(120, data.length * 32)}>
      <BarChart data={data} layout="vertical" margin={{ top: 5, right: 20, bottom: 0, left: 90 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
        <XAxis type="number" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} allowDecimals={false} />
        <YAxis type="category" dataKey="label" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} width={85} />
        <Tooltip contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 10, fontSize: 12 }} />
        <Bar dataKey="count" radius={[0, 4, 4, 0]}>
          {data.map((entry, index) => <Cell key={index} fill={entry.color} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}
```

- [ ] **Step 2: Integrar em `CampaignDetail.tsx`**

No topo do arquivo, junto aos imports de `lazy`/`Suspense` já existentes (ou adicionar `lazy`/`Suspense` de `react` se ainda não importados nesse arquivo — confirmar via leitura antes):

```typescript
const BatchSentChart = lazy(() => import('@/components/charts/LazyCampaignCharts').then(m => ({ default: m.BatchSentChart })))
const EmailFunnelChart = lazy(() => import('@/components/charts/LazyCampaignCharts').then(m => ({ default: m.EmailFunnelChart })))
const ErrorBreakdownChart = lazy(() => import('@/components/charts/LazyCampaignCharts').then(m => ({ default: m.ErrorBreakdownChart })))
```

Adicionar as queries de dados (junto às outras `useQuery` do componente, antes do `return`):

```typescript
  const { data: batchEvents } = useQuery<DbCampaignEvent[]>({
    queryKey: ['campaign-batch-events', id],
    queryFn: async () => {
      const { data } = await supabase
        .from('campaign_events')
        .select('*')
        .eq('campaign_id', id!)
        .eq('event_type', 'batch_sent')
        .order('created_at', { ascending: true })
        .limit(100)
      return (data ?? []) as DbCampaignEvent[]
    },
    enabled: !!id,
    refetchInterval: campaign?.status === 'enviando' ? 15_000 : false,
  })

  const { data: errorBreakdown } = useQuery<{ error_kind: string; count: number }[]>({
    queryKey: ['campaign-error-breakdown', id],
    queryFn: async () => {
      const { data } = await supabase.rpc('campaign_error_breakdown', { p_campaign_id: id })
      return (data ?? []) as { error_kind: string; count: number }[]
    },
    enabled: !!id && failedCount > 0,
  })
```

Montar os dados formatados (perto das outras variáveis derivadas, ex: perto de `failedKindsSorted`):

```typescript
  const batchChartData = (batchEvents ?? []).map(evt => ({
    time: new Date(evt.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    sent: (evt.metadata as { sent?: number }).sent ?? 0,
    failed: (evt.metadata as { failed?: number }).failed ?? 0,
  }))

  const emailFunnelData = isEmail ? [
    { stage: 'Enviado', count: campaign?.sent_count ?? 0 },
    { stage: 'Aberto', count: campaign?.open_count ?? 0 },
    { stage: 'Clicado', count: campaign?.click_count ?? 0 },
  ] : []

  const errorBreakdownChartData = (errorBreakdown ?? []).map(row => {
    const meta = getErrorMeta(row.error_kind as RecipientErrorKind)
    const toneColorMap: Record<string, string> = { red: '#ef4444', orange: '#f97316', amber: '#f59e0b', zinc: '#71717a' }
    return { label: meta.label, count: row.count, color: toneColorMap[meta.tone] ?? '#71717a' }
  })
```

Renderizar os 3 gráficos (logo depois do `<CampaignTimeline campaignId={id!} />` da Task 2, envolvidos em `<Suspense>`):

```typescript
      {batchChartData.length > 0 && (
        <div className="bg-card border rounded-xl p-4">
          <h3 className="text-sm font-semibold mb-3">Enviados vs. falhas ao longo do tempo</h3>
          <Suspense fallback={<div className="h-[180px]" />}>
            <BatchSentChart data={batchChartData} />
          </Suspense>
        </div>
      )}

      {isEmail && emailFunnelData.some(d => d.count > 0) && (
        <div className="bg-card border rounded-xl p-4">
          <h3 className="text-sm font-semibold mb-3">Funil de e-mail</h3>
          <Suspense fallback={<div className="h-[160px]" />}>
            <EmailFunnelChart data={emailFunnelData} />
          </Suspense>
        </div>
      )}

      {errorBreakdownChartData.length > 0 && (
        <div className="bg-card border rounded-xl p-4">
          <h3 className="text-sm font-semibold mb-3">Falhas por tipo de erro</h3>
          <Suspense fallback={<div className="h-[120px]" />}>
            <ErrorBreakdownChart data={errorBreakdownChartData} />
          </Suspense>
        </div>
      )}
```

Confirmar via leitura que `lazy`/`Suspense` já são importados de `react` em `CampaignDetail.tsx` (se não, adicionar ao import existente de `react`).

- [ ] **Step 3: `npx tsc --noEmit` e `npm run build`**

Run: `npx tsc --noEmit && npm run build`
Expected: ambos limpos.

- [ ] **Step 4: Commit**

```bash
git add src/components/charts/LazyCampaignCharts.tsx src/pages/CampaignDetail.tsx
git commit -m "feat(observability): 3 graficos de campanha (enviados/falhas, funil email, breakdown de erro)"
```

---

### Task 4: Filtro por tipo de erro na lista de destinatários

**Files:**
- Modify: `src/pages/CampaignDetail.tsx`

- [ ] **Step 1: Adicionar o estado**

Junto a `const [filter, setFilter] = useState<FilterTab>('todos')` e `const [search, setSearch] = useState('')` (linhas 81-82):

```typescript
  const [errorKindFilter, setErrorKindFilter] = useState<string>('todos')
```

- [ ] **Step 2: Aplicar o filtro em `filteredRecipients`**

Modificar a função de filtro existente (linhas 543-557) para considerar `errorKindFilter` quando a aba ativa é `'falhou'`:

```typescript
  const filteredRecipients = tableRecipients.filter(r => {
    // 'processando' é estado interno temporário — exibe na aba 'pendente'
    const displayStatus = r.status === 'processando' ? 'pendente' : r.status
    if (filter !== 'todos' && displayStatus !== filter) return false
    if (filter === 'falhou' && errorKindFilter !== 'todos' && (r.error_kind ?? 'unknown') !== errorKindFilter) return false
    if (search) {
      const q = search.toLowerCase()
      return (
        r.leads?.name?.toLowerCase().includes(q) ||
        r.leads?.email?.toLowerCase().includes(q) ||
        r.leads?.phone?.toLowerCase().includes(q) ||
        false
      )
    }
    return true
  })
```

- [ ] **Step 3: Renderizar o select, só visível na aba "Falhou"**

Logo depois do bloco `{/* Filter tabs */}` (fecha na linha ~1538 com `</div>`), adicione:

```typescript
          {filter === 'falhou' && failedKindsSorted.length > 1 && (
            <div className="mt-2">
              <select
                value={errorKindFilter}
                onChange={e => setErrorKindFilter(e.target.value)}
                className="text-xs border border-input rounded-lg px-2 py-1 bg-background"
              >
                <option value="todos">Todos os tipos de erro</option>
                {failedKindsSorted.map(([kind, count]) => (
                  <option key={kind} value={kind}>
                    {getErrorMeta(kind as RecipientErrorKind).label} ({count})
                  </option>
                ))}
              </select>
            </div>
          )}
```

- [ ] **Step 4: `npx tsc --noEmit`**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

- [ ] **Step 5: Commit**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "feat(observability): filtro por tipo de erro na lista de destinatarios"
```

---

### Task 5: Badge de saúde no Comparativo (`Campaigns.tsx`)

**Files:**
- Modify: `src/pages/Campaigns.tsx`

- [ ] **Step 1: Adicionar `pause_reason` ao select existente**

Modificar a linha 118 (dentro da query `analyticsData`, sem criar query nova):

```typescript
        .select('id, name, channel, status, pause_reason, total_recipients, sent_count, failed_count, open_count, click_count, completed_at')
```

- [ ] **Step 2: Renderizar o badge**

Na coluna "Campanha" da tabela do Comparativo (dentro do `<td>` que já renderiza o ícone de canal + nome + barra de progresso, por volta das linhas 514-529), adicionar o badge logo depois do nome:

```typescript
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2 min-w-0">
                            {c.channel === 'email'
                              ? <EnvelopeSimple size={13} className="text-brand-blue flex-shrink-0" />
                              : <WhatsappLogo size={13} className="text-green-500 flex-shrink-0" />}
                            <Link to={`/campaigns/${c.id}`} className="font-medium truncate hover:text-brand-blue transition-colors max-w-[180px]">
                              {c.name}
                            </Link>
                            {c.status === 'pausada' && c.pause_reason && (
                              <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-md flex-shrink-0 ${
                                c.pause_reason === 'error' ? 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400'
                                : c.pause_reason === 'no_engagement' ? 'bg-orange-100 text-orange-700 dark:bg-orange-950/40 dark:text-orange-400'
                                : 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400'
                              }`}>
                                {c.pause_reason === 'error' ? 'Erro' : c.pause_reason === 'no_engagement' ? 'Sem resposta' : c.pause_reason === 'rate_limit' ? 'Limite' : 'Pausada'}
                              </span>
                            )}
                          </div>
```

(o restante do `<td>`, incluindo a barra de progresso na linha seguinte, permanece intocado — este step só insere o `<span>` do badge dentro da `<div>` já existente)

- [ ] **Step 3: `npx tsc --noEmit`**

Run: `npx tsc --noEmit`
Expected: sem erros novos (confirmar que `DbCampaign` já inclui `pause_reason` no tipo — já é uma coluna real de `campaigns` usada em `CampaignDetail.tsx`, deve já estar no tipo).

- [ ] **Step 4: Commit**

```bash
git add src/pages/Campaigns.tsx
git commit -m "feat(observability): badge de saude por pause_reason no Comparativo"
```

---

### Task 6: Revisão react-reviewer + build final

**Files:**
- Nenhum arquivo novo — revisão dos diffs das Tasks 1-5.

- [ ] **Step 1: Dispatch de revisor react-reviewer (sonnet)**

Pontos a confirmar: (a) `CampaignTimeline`/`LazyCampaignCharts` seguem os padrões de hooks/render do resto do arquivo (sem violar regras de hooks, sem lógica condicional antes de hooks); (b) a assinatura Realtime nova está no MESMO canal (não um `supabase.channel()` duplicado); (c) os 3 gráficos realmente ficam fora do bundle inicial (lazy-loaded, mesmo padrão de `LazyCharts.tsx`); (d) o filtro de erro e o badge não introduziram nenhuma query nova além do já permitido pela spec; (e) nenhuma regressão visual/funcional nos blocos vizinhos que foram só "ponto de inserção" (timeline de sequência, banner de progresso, tabs de filtro, tabela do Comparativo).

- [ ] **Step 2: `npm run build` final**

Run: `npx tsc --noEmit && npm run build`
Expected: ambos limpos, incluindo o bundle-size check informal (confirmar que o chunk de `LazyCampaignCharts` aparece separado no output do build, não dentro do chunk principal de `CampaignDetail`).

---

### Task 7: Teste funcional real via Playwright (executado pelo controller, não por subagent)

Esta task usa ferramentas MCP de browser — só o controller desta sessão tem acesso. Não delegar a subagent.

**Files:**
- Nenhum arquivo novo.

- [ ] **Step 1: Deploy do frontend (confirmar com o usuário antes)**

`git push origin main`, depois "Implantar" no serviço `dizpara-front` via API do Easypanel (mesmo padrão já usado nesta sessão para o deploy do calendário) — seguro clicar sem avisar, mas ainda confirmar antes de executar.

- [ ] **Step 2: Criar dados de teste via SSH/SQL**

Usando o org de teste (`1ebf2337-4e4e-4180-839b-3da2a7218f77`):
- Uma campanha WhatsApp de teste com 3-4 `campaign_events` de tipos variados (`campaign_started`, `batch_sent`, `paused_daily_limit`) inseridos manualmente.
- Uma campanha de e-mail de teste com `status='pausada'`, `pause_reason='error'`, `consecutive_failures=5` (o estado exato que o circuit breaker deixaria) — para finalmente testar o botão "Retomar" via UI real, fechando a verificação que ficou pendente na Fase 2 (só foi possível confirmar via leitura de código até agora, não via UI).
- Alguns `campaign_recipients` com `status='falhou'` e `error_kind` variados, pra exercitar o filtro da Task 4 e o gráfico de breakdown da Task 3.

- [ ] **Step 3: Verificar via Playwright**

Navegar para `/campaigns/<id-da-campanha-whatsapp-teste>` e confirmar: `CampaignTimeline` renderiza os eventos inseridos com ícone/tom corretos; o gráfico de enviados/falhas aparece; o filtro por tipo de erro aparece na aba "Falhou" e filtra corretamente; navegar para `/campaigns` → "Comparativo" e confirmar o badge de pausa aparece (se a campanha de teste tiver `sent_count > 0` para aparecer no ranking).

Navegar para `/campaigns/<id-da-campanha-email-teste>`, clicar em "Retomar", e confirmar que a campanha volta para `status='enviando'`/`pause_reason=null` — isso valida `resume_campaign()` end-to-end com JWT real de usuário (a limitação documentada na Fase 2 Task 3, onde psql direto não conseguia reproduzir isso).

- [ ] **Step 4: Limpar os dados de teste**

Deletar as campanhas/recipients/eventos de teste via SSH/SQL (o `ON DELETE CASCADE` de `campaign_events`/`campaign_recipients` para `campaigns` cobre a maior parte, mas confirmar que nada fica órfão).

- [ ] **Step 5: Registrar no ledger**

```
## Observabilidade de Campanhas — Fase 4 (Frontend)
Task 1: complete (commit <hash>) - DbCampaignEvent + campaignEventMeta
Task 2: complete (commit <hash>, review react-reviewer Approved) - CampaignTimeline + realtime INSERT em campaign_events
Task 3: complete (commit <hash>, review react-reviewer Approved) - 3 graficos (LazyCampaignCharts)
Task 4: complete (commit <hash>) - filtro por tipo de erro
Task 5: complete (commit <hash>) - badge de saude no Comparativo
Task 7: complete - deploy real, verificado via Playwright contra producao com dados de teste; botao "Retomar" confirmado end-to-end para pause_reason='error' + channel='email' (fecha a lacuna de verificacao da Fase 2)
FASE 4: 6/6 tasks completas (Task 6 era so revisao/build, sem commit proprio).

# PROJETO OBSERVABILIDADE DE CAMPANHAS — COMPLETO (Fases 1-4)
```

## Self-Review

**Cobertura da spec:** `CampaignTimeline` (Task 2) ✅, 3 gráficos (Task 3) ✅, filtro por erro (Task 4) ✅, badge no Comparativo (Task 5) ✅, Realtime em `campaign_events` no mesmo canal (Task 2 Step 3) ✅, teste funcional real incluindo o fechamento da lacuna de verificação da Fase 2 (Task 7) ✅.

**Placeholders:** nenhum "TBD" — todo código é completo, com nomes de campo/variável confirmados por leitura real de `recipientErrorMeta.tsx`, `LazyCharts.tsx`, `CampaignDetail.tsx` (linhas 81-82, 213-291, 520-570, 1195-1539) e `Campaigns.tsx` (linhas 113-127, 473-565) nesta sessão.

**Consistência:** `CampaignEventMeta`/`getCampaignEventMeta`/`EVENT_TONE_CLASSES` (Task 1) usados com os mesmos nomes exatos na Task 2. `DbCampaignEvent` (Task 1) usado identicamente nas Tasks 2 e 3. `errorKindFilter` (Task 4) é uma variável nova sem conflito com `filter`/`search` já existentes.

**Import do Supabase client:** a Task 2 Step 1 marca explicitamente para confirmar o caminho real de import antes de escrever o componente novo, em vez de assumir — evita o tipo de erro de import que causou o incidente da Fase 3 (arquivo `_shared` nunca deployado).
