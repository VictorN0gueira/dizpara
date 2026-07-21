# Resumo Pós-Campanha — Fase 3: CampaignSummaryCard — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Construir o card de resumo pós-campanha (duração, quem disparou, comparação/ranking, nota de saúde A-D, sugestão de horário, anotação livre, insights automáticos) e integrá-lo em `CampaignDetail.tsx`.

**Architecture:** Duas funções puras testáveis isoladamente (`campaignHealthGrade.ts`, `campaignInsights.ts`) + um componente novo (`CampaignSummaryCard.tsx`, mesmo padrão de `CampaignTimeline.tsx`) que as consome junto com as RPCs da Fase 1. Todos os hooks do componente são chamados incondicionalmente (regra de hooks); o retorno `null` para campanhas não concluídas acontece só no JSX final, nunca entre hooks.

**Tech Stack:** React, TanStack Query, TypeScript puro (funções sem dependência de React nas duas libs novas).

## Global Constraints

- **Regra de hooks**: `useState`/`useQuery`/`useMutation` do `CampaignSummaryCard` devem ser chamados sempre, em toda renderização, na mesma ordem — nunca depois de um `if (...) return null`. O `enabled:` das queries controla se a rede é chamada; o retorno condicional do componente é a ÚLTIMA linha antes do JSX de retorno.
- Nenhuma query nova além das já previstas (`campaign_benchmark`, `profiles`, `channel_best_send_hour`, `campaign_events` — esta última com a MESMA queryKey (`['campaign-events', campaign.id]`) e queryFn já usada por `CampaignTimeline.tsx`, para que o TanStack Query deduplique automaticamente em vez de disparar 2 requisições idênticas quando os dois componentes estão montados juntos).
- `notes` só é editável por `isAdmin` (a policy `campaigns_update_admin`, migration 144, já exige owner/admin para UPDATE em `campaigns` — a UI deve refletir essa mesma regra, não só confiar no banco pra rejeitar).
- Nunca disparar campanha real para leads reais para testar — usar dados de teste no org `1ebf2337-4e4e-4180-839b-3da2a7218f77`.

---

### Task 1: `src/lib/campaignHealthGrade.ts`

**Files:**
- Create: `src/lib/campaignHealthGrade.ts`

**Interfaces:**
- Produces: `CampaignBenchmark` (interface), `computeHealthGrade(campaign, events, benchmark, engagementRate): 'A'|'B'|'C'|'D'`. Consumida pela Task 3.

- [ ] **Step 1: Escrever o arquivo**

```typescript
import type { DbCampaign, DbCampaignEvent } from '@/types/database'

export interface CampaignBenchmark {
  sample_size: number | null
  avg_delivery_rate: number | null
  avg_failure_rate: number | null
  avg_open_rate: number | null
  avg_click_rate: number | null
  avg_duration_seconds: number | null
  rank: number | null
  total_ranked: number | null
}

// Eventos que indicam que algo deu errado durante o envio — mesmo que a
// campanha tenha terminado "concluida", esses sinais pesam contra a nota.
const NEGATIVE_EVENT_TYPES = new Set([
  'circuit_breaker_tripped',
  'instance_disconnected',
  'paused_error',
  'paused_no_engagement',
])

/**
 * Nota de saúde consolidada (A-D) combinando entrega, engajamento (calculado
 * pelo chamador — abertura pra email, resposta pra WhatsApp — e passado aqui
 * já pronto pra manter esta função agnóstica de canal) e ausência de
 * incidentes negativos durante o envio.
 */
export function computeHealthGrade(
  campaign: DbCampaign,
  events: DbCampaignEvent[],
  _benchmark: CampaignBenchmark | null,
  engagementRate: number | null,
): 'A' | 'B' | 'C' | 'D' {
  const deliveryRate = campaign.total_recipients > 0 ? campaign.sent_count / campaign.total_recipients : 0
  const hasNegativeEvent = events.some(e => NEGATIVE_EVENT_TYPES.has(e.event_type))

  if (hasNegativeEvent) return deliveryRate >= 0.7 ? 'C' : 'D'
  if (deliveryRate >= 0.95 && (engagementRate === null || engagementRate >= 0.2)) return 'A'
  if (deliveryRate >= 0.85) return 'B'
  if (deliveryRate >= 0.6) return 'C'
  return 'D'
}
```

(`_benchmark` fica sem uso direto nesta primeira versão — a nota é baseada em dados absolutos da própria campanha, não relativos a outras; o parâmetro é mantido na assinatura porque o plano aprovado já previu essa entrada para uma iteração futura que compare a nota também contra a média. Prefixo `_` sinaliza intencionalmente não-usado, evita warning de lint.)

- [ ] **Step 2: `npx tsc --noEmit`**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

- [ ] **Step 3: Commit**

```bash
git add src/lib/campaignHealthGrade.ts
git commit -m "feat(campaign-summary): funcao pura computeHealthGrade (nota A-D)"
```

---

### Task 2: `src/lib/campaignInsights.ts`

**Files:**
- Create: `src/lib/campaignInsights.ts`

**Interfaces:**
- Consumes: `CampaignBenchmark` (Task 1).
- Produces: `buildCampaignInsights(campaign, benchmark, variantStats, failedByKind): string[]`. Consumida pela Task 3.

- [ ] **Step 1: Escrever o arquivo**

```typescript
import type { DbCampaign, RecipientErrorKind } from '@/types/database'
import { getErrorMeta } from '@/lib/recipientErrorMeta'
import type { CampaignBenchmark } from '@/lib/campaignHealthGrade'

type VariantStats = Record<number, { sent: number; opened: number; clicked: number }>

/**
 * Gera até 3 frases de insight a partir de dados já calculados na página
 * (nenhuma chamada nova, nenhuma IA) — comparação com a média, erro
 * dominante, e diferença entre variantes de A/B teste.
 */
export function buildCampaignInsights(
  campaign: DbCampaign,
  benchmark: CampaignBenchmark | null,
  variantStats: VariantStats | null,
  failedByKind: Record<string, number>,
): string[] {
  const insights: string[] = []
  const channelLabel = campaign.channel === 'email' ? 'e-mail' : 'WhatsApp'

  if (benchmark && (benchmark.sample_size ?? 0) >= 3 && benchmark.avg_delivery_rate != null && campaign.total_recipients > 0) {
    const deliveryRate = campaign.sent_count / campaign.total_recipients
    const diffPct = Math.round((deliveryRate - benchmark.avg_delivery_rate) * 100)
    if (Math.abs(diffPct) >= 5) {
      insights.push(
        diffPct > 0
          ? `Taxa de entrega ${diffPct}% acima da média das suas outras campanhas de ${channelLabel}.`
          : `Taxa de entrega ${Math.abs(diffPct)}% abaixo da média das suas outras campanhas de ${channelLabel}.`
      )
    }
  }

  const failedTotal = Object.values(failedByKind).reduce((a, b) => a + b, 0)
  if (failedTotal > 0) {
    const sorted = Object.entries(failedByKind).sort((a, b) => b[1] - a[1])
    const [topKind, topCount] = sorted[0]
    const pct = Math.round((topCount / failedTotal) * 100)
    if (pct >= 50) {
      const label = getErrorMeta(topKind as RecipientErrorKind).label
      insights.push(`${pct}% das falhas foram por "${label}" — considere higienizar a lista antes da próxima campanha.`)
    }
  }

  if (variantStats && Object.keys(variantStats).length >= 2) {
    const entries = Object.entries(variantStats).map(([vi, s]) => ({
      vi: Number(vi),
      rate: s.sent > 0 ? s.opened / s.sent : 0,
    }))
    entries.sort((a, b) => b.rate - a.rate)
    const [best, second] = entries
    if (best && second && best.rate > second.rate) {
      const diffPct = Math.round(((best.rate - second.rate) / (second.rate || 0.01)) * 100)
      if (diffPct >= 10) {
        const label = String.fromCharCode(65 + best.vi)
        insights.push(`Variante ${label} teve ${diffPct}% mais aberturas que as demais.`)
      }
    }
  }

  return insights.slice(0, 3)
}
```

- [ ] **Step 2: `npx tsc --noEmit`**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

- [ ] **Step 3: Commit**

```bash
git add src/lib/campaignInsights.ts
git commit -m "feat(campaign-summary): funcao pura buildCampaignInsights"
```

---

### Task 3: `src/components/campaigns/CampaignSummaryCard.tsx`

**Files:**
- Create: `src/components/campaigns/CampaignSummaryCard.tsx`

**Interfaces:**
- Consumes: `computeHealthGrade`/`CampaignBenchmark` (Task 1), `buildCampaignInsights` (Task 2), RPCs `campaign_benchmark`/`channel_best_send_hour` (Fase 1).
- Produces: componente `CampaignSummaryCard({ campaign, recipients, variantStats, failedByKind, isAdmin })`.

- [ ] **Step 1: Escrever o componente**

Leia `src/components/campaigns/CampaignTimeline.tsx` primeiro para confirmar que o import do client Supabase continua `@/lib/supabase` e que o padrão de `useQuery` bate. Depois crie:

```typescript
import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Clock, User, TrendUp, TrendDown, Trophy, NotePencil, Lightbulb } from '@phosphor-icons/react'
import { supabase } from '@/lib/supabase'
import { computeHealthGrade, type CampaignBenchmark } from '@/lib/campaignHealthGrade'
import { buildCampaignInsights } from '@/lib/campaignInsights'
import type { DbCampaign, DbCampaignEvent, DbCampaignRecipient } from '@/types/database'

interface CampaignSummaryCardProps {
  campaign: DbCampaign
  recipients: DbCampaignRecipient[]
  variantStats: Record<number, { sent: number; opened: number; clicked: number }> | null
  failedByKind: Record<string, number>
  isAdmin: boolean
}

interface BestSendHour {
  best_hour: number | null
  reply_rate: number | null
  sample_size: number | null
}

function formatDuration(startedAt: string | null, completedAt: string | null): string {
  if (!startedAt || !completedAt) return '—'
  const ms = new Date(completedAt).getTime() - new Date(startedAt).getTime()
  if (ms <= 0) return '—'
  const totalMinutes = Math.round(ms / 60000)
  const days = Math.floor(totalMinutes / 1440)
  const hours = Math.floor((totalMinutes % 1440) / 60)
  const minutes = totalMinutes % 60
  if (days > 0) return `${days} dia${days > 1 ? 's' : ''}${hours > 0 ? ` e ${hours}h` : ''}`
  if (hours > 0) return `${hours}h${minutes > 0 ? `${minutes}min` : ''}`
  return `${minutes}min`
}

const GRADE_COLORS: Record<string, string> = {
  A: 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400 border-green-200 dark:border-green-900',
  B: 'bg-brand-blue/10 text-brand-blue border-brand-blue/30',
  C: 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400 border-amber-200 dark:border-amber-900',
  D: 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400 border-red-200 dark:border-red-900',
}

export function CampaignSummaryCard({ campaign, recipients, variantStats, failedByKind, isAdmin }: CampaignSummaryCardProps) {
  const qc = useQueryClient()
  const [notesDraft, setNotesDraft] = useState(campaign.notes ?? '')
  const [notesDirty, setNotesDirty] = useState(false)

  const isConcluded = campaign.status === 'concluida'

  // Todos os hooks abaixo são chamados incondicionalmente (regra de hooks) —
  // `enabled` controla a rede, não a chamada do hook em si.
  const { data: benchmark } = useQuery<CampaignBenchmark>({
    queryKey: ['campaign-benchmark', campaign.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('campaign_benchmark', { p_campaign_id: campaign.id })
      if (error) throw error
      return data as CampaignBenchmark
    },
    enabled: isConcluded,
  })

  const { data: starterProfile } = useQuery<{ id: string; name: string } | null>({
    queryKey: ['profile-name', campaign.started_by],
    queryFn: async () => {
      const { data } = await supabase.from('profiles').select('id, name').eq('id', campaign.started_by!).single()
      return data ?? null
    },
    enabled: isConcluded && !!campaign.started_by,
  })

  const { data: bestHour } = useQuery<BestSendHour>({
    queryKey: ['channel-best-send-hour', campaign.channel],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('channel_best_send_hour', { p_channel: campaign.channel })
      if (error) throw error
      return data as BestSendHour
    },
    enabled: isConcluded && campaign.channel === 'whatsapp',
  })

  const { data: campaignEvents } = useQuery<DbCampaignEvent[]>({
    queryKey: ['campaign-events', campaign.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('campaign_events')
        .select('*')
        .eq('campaign_id', campaign.id)
        .order('created_at', { ascending: false })
        .limit(200)
      if (error) throw error
      return (data ?? []) as DbCampaignEvent[]
    },
    enabled: isConcluded,
  })

  const saveNotesMutation = useMutation({
    mutationFn: async (notes: string) => {
      const { error } = await supabase.from('campaigns').update({ notes }).eq('id', campaign.id)
      if (error) throw error
    },
    onSuccess: (_data, notes) => {
      setNotesDirty(false)
      qc.setQueryData<DbCampaign>(['campaign', campaign.id], old => old ? { ...old, notes } : old)
    },
  })

  if (!isConcluded) return null

  const deliveryRate = campaign.total_recipients > 0 ? campaign.sent_count / campaign.total_recipients : 0
  const durationText = formatDuration(campaign.started_at, campaign.completed_at)
  const starterName = campaign.started_by ? (starterProfile?.name ?? '…') : 'Disparo automático'

  const showComparison = !!benchmark && (benchmark.sample_size ?? 0) >= 3
  const deliveryDiffPct = showComparison && benchmark!.avg_delivery_rate != null
    ? Math.round((deliveryRate - benchmark!.avg_delivery_rate) * 100)
    : null

  let engagementRate: number | null = null
  if (campaign.channel === 'email' && campaign.sent_count > 0) {
    engagementRate = campaign.open_count / campaign.sent_count
  } else if (campaign.channel === 'whatsapp' && campaign.sent_count > 0) {
    const repliedCount = recipients.filter(r => r.replied_at).length
    engagementRate = repliedCount / campaign.sent_count
  }

  const healthGrade = computeHealthGrade(campaign, campaignEvents ?? [], benchmark ?? null, engagementRate)
  const insights = buildCampaignInsights(campaign, benchmark ?? null, variantStats, failedByKind)

  return (
    <div className="bg-card border rounded-xl p-4 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Resumo da campanha</h3>
        <span className={`text-xs font-bold px-2 py-0.5 rounded-md border ${GRADE_COLORS[healthGrade]}`}>
          Nota {healthGrade}
        </span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
        <div className="flex items-center gap-2">
          <Clock size={14} className="text-muted-foreground" />
          <span>Duração: <strong>{durationText}</strong></span>
        </div>
        <div className="flex items-center gap-2">
          <User size={14} className="text-muted-foreground" />
          <span>Disparada por: <strong>{starterName}</strong></span>
        </div>
      </div>

      {showComparison && deliveryDiffPct !== null && (
        <div className="flex items-center gap-2 text-sm">
          {deliveryDiffPct >= 0 ? <TrendUp size={14} className="text-green-600" /> : <TrendDown size={14} className="text-destructive" />}
          <span>
            Taxa de entrega {Math.abs(deliveryDiffPct)}% {deliveryDiffPct >= 0 ? 'acima' : 'abaixo'} da média
            {benchmark?.rank && benchmark?.total_ranked && (
              <> — sua {benchmark.rank}ª melhor campanha de {campaign.channel === 'email' ? 'e-mail' : 'WhatsApp'} (de {benchmark.total_ranked})</>
            )}
          </span>
        </div>
      )}

      {campaign.channel === 'whatsapp' && bestHour?.best_hour != null && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Trophy size={14} />
          <span>Campanhas enviadas às {bestHour.best_hour}h têm {bestHour.reply_rate}% de taxa de resposta — considere esse horário na próxima.</span>
        </div>
      )}

      {insights.length > 0 && (
        <ul className="space-y-1">
          {insights.map((text, i) => (
            <li key={i} className="flex items-start gap-2 text-xs text-muted-foreground">
              <Lightbulb size={12} className="mt-0.5 flex-shrink-0" />
              <span>{text}</span>
            </li>
          ))}
        </ul>
      )}

      {isAdmin && (
        <div className="space-y-1.5 pt-2 border-t">
          <div className="flex items-center gap-2">
            <NotePencil size={13} className="text-muted-foreground" />
            <label className="text-xs font-medium text-muted-foreground">Anotações</label>
          </div>
          <textarea
            value={notesDraft}
            onChange={e => { setNotesDraft(e.target.value); setNotesDirty(true) }}
            placeholder="Registre aprendizados sobre essa campanha..."
            className="w-full text-sm border border-input rounded-lg px-3 py-2 bg-background resize-none"
            rows={2}
          />
          {notesDirty && (
            <button
              type="button"
              onClick={() => saveNotesMutation.mutate(notesDraft)}
              disabled={saveNotesMutation.isPending}
              className="text-xs font-medium text-brand-blue hover:underline disabled:opacity-50"
            >
              {saveNotesMutation.isPending ? 'Salvando...' : 'Salvar'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
```

- [ ] **Step 2: `npx tsc --noEmit`**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

- [ ] **Step 3: Commit**

```bash
git add src/components/campaigns/CampaignSummaryCard.tsx
git commit -m "feat(campaign-summary): CampaignSummaryCard (duracao, ranking, nota de saude, insights, anotacao)"
```

---

### Task 4: Integração em `CampaignDetail.tsx`

**Files:**
- Modify: `src/pages/CampaignDetail.tsx`

- [ ] **Step 1: Import**

Junto aos outros imports de componentes locais (perto de `import { CampaignTimeline } from '@/components/campaigns/CampaignTimeline'`):

```typescript
import { CampaignSummaryCard } from '@/components/campaigns/CampaignSummaryCard'
```

- [ ] **Step 2: Renderizar**

Localize o fechamento do bloco de Stats (cards de métrica) — procure pelo `</div>` seguido de uma linha em branco e do comentário `{/* Conexões ativas — exibido apenas quando multi-instância está configurado */}`. Insira ENTRE os dois:

```typescript
      <CampaignSummaryCard
        campaign={campaign}
        recipients={recipients ?? []}
        variantStats={variantStats}
        failedByKind={failedByKind}
        isAdmin={isAdmin}
      />

      {/* Conexões ativas — exibido apenas quando multi-instância está configurado */}
```

(`recipients`, `variantStats`, `failedByKind`, `isAdmin` já existem como variáveis no componente — confirme os nomes exatos lendo o arquivo antes de aplicar, mas já foram confirmados nesta sessão de planejamento: `isAdmin` vem de `useOrg()` linha 84, `variantStats`/`failedByKind` são calculados nas linhas 523/586.)

**IMPORTANTE**: não altere mais nada no arquivo além dessas duas inserções pontuais.

- [ ] **Step 3: `npx tsc --noEmit` e `npm run build`**

Run: `npx tsc --noEmit && npm run build`
Expected: ambos limpos.

- [ ] **Step 4: Commit**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "feat(campaign-summary): integra CampaignSummaryCard em CampaignDetail"
```

---

### Task 5: Revisão + deploy + verificação funcional

**Files:**
- Nenhum arquivo novo.

- [ ] **Step 1: Dispatch de revisor react-reviewer (sonnet)**

Pontos a confirmar: (a) **todos os hooks do `CampaignSummaryCard` são chamados incondicionalmente, sem nenhum `return` entre eles** (o `if (!isConcluded) return null` deve ser a última linha antes do JSX) — isso é o ponto mais crítico desta revisão, verificar linha por linha; (b) a query de `campaign_events` usa a MESMA queryKey (`['campaign-events', campaign.id]`) e queryFn que `CampaignTimeline.tsx` já usa, pra deduplicar corretamente via TanStack Query; (c) `notes` só é editável quando `isAdmin`; (d) nenhuma regressão em `CampaignDetail.tsx` fora das 2 inserções pontuais da Task 4.

- [ ] **Step 2: Confirmar com o usuário antes de aplicar no frontend de produção**

Deploy real do frontend (`git push` + "Implantar" no `dizpara-front` via Easypanel).

- [ ] **Step 3: Verificação funcional real via Playwright**

Usar uma campanha de teste já concluída (org `1ebf2337-4e4e-4180-839b-3da2a7218f77`) — pode reusar o padrão de dados de teste já usado nas fases anteriores desta sessão (campanha WhatsApp concluída com `started_at`/`completed_at`/`sent_count`/`total_recipients` preenchidos). Confirmar: card "Resumo da campanha" aparece com duração formatada corretamente, nota de saúde (A-D) coerente com os dados de teste, campo de anotação salva e persiste após reload (só visível pra admin), e nenhum erro de console novo. Remover a campanha de teste ao final.

- [ ] **Step 4: Registrar no ledger**

```
## Resumo Pós-Campanha — Fase 3 (CampaignSummaryCard)
Task 1: complete (commit <hash>) - computeHealthGrade (funcao pura)
Task 2: complete (commit <hash>) - buildCampaignInsights (funcao pura)
Task 3: complete (commit <hash>, review react-reviewer Approved) - CampaignSummaryCard (hooks incondicionais confirmados)
Task 4: complete (commit <hash>) - integracao em CampaignDetail.tsx
Task 5: complete - deploy real, verificado via Playwright com dados de teste
FASE 3: 5/5 tasks completas.
```

## Self-Review

**Cobertura:** todos os 11 sub-itens do escopo pedido (componente base, benchmark, profile, best-hour, duração, comparação/ranking, nota de saúde, sugestão de horário, anotação livre, insights, integração) estão cobertos nas 4 tasks de implementação.

**Placeholders:** nenhum — código completo em todas as tasks, incluindo a lógica real de formatação de duração, cálculo de engajamento por canal, e as 3 categorias de insight.

**Consistência de tipos:** `CampaignBenchmark` (Task 1) é importado e usado identicamente na Task 2 e Task 3, sem redefinição duplicada. `variantStats`/`failedByKind` usam exatamente os mesmos nomes e formatos (`Record<number, {sent,opened,clicked}>` / `Record<string, number>`) já existentes em `CampaignDetail.tsx`, confirmados por leitura direta nesta sessão de planejamento.

**Risco de hooks corrigido preventivamente:** um rascunho inicial deste plano tinha o `if (campaign.status !== 'concluida') return null` logo após os dois `useState`, ANTES das 4 chamadas de `useQuery`/`useMutation` — isso violaria a regra de hooks caso o `status` da campanha mudasse com o componente já montado (cenário real neste app, via Realtime). A versão final do Step 1 da Task 3 corrige isso: todos os hooks são chamados incondicionalmente, com `enabled: isConcluded` controlando a rede, e o retorno condicional é a última linha antes do JSX.
