# Pipeline / Kanban — Fase 1: Fundação (tipo + select + componentes de card compartilhados) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development para implementar tarefa a tarefa. Steps usam checkbox (`- [ ]`) para tracking.

**Goal:** Preparar a base para as Fases 2-6 do plano maior de melhoria do Kanban/Pipeline: corrigir o tipo `DbLead` (campos reais do banco que faltam no TS), ampliar o `select` da coluna do Kanban pros campos que as próximas fases vão exibir, e eliminar a duplicação de JSX de card entre desktop/overlay/mobile extraindo pedaços visuais compartilhados.

**Architecture:** Em vez de um único componente `LeadKanbanCard` com uma prop `variant` que decidiria condicionalmente se chama `useDraggable` (arriscado: overlay e o card real do board ficam montados **simultaneamente** durante um arraste, e ambos com `useDraggable({id: lead.id})` no mesmo `DndContext` causaria registro duplicado do mesmo id no dnd-kit), a extração é de **subcomponentes de apresentação puros** (`SourceBadge`, `LeadContactInfo`, `LeadTagsFooter`) num novo arquivo `LeadCardParts.tsx`. Cada card (desktop `KanbanCard`, `KanbanCardOverlay`, e o card mobile em `Pipeline.tsx`) continua sendo seu próprio componente — com seu próprio hook de drag (ou nenhum) — mas todos passam a renderizar os mesmos pedaços visuais. Isso elimina a duplicação real (a lógica de exibição de cada campo) sem introduzir risco no drag-and-drop.

**Tech Stack:** React + TypeScript (Vite), @dnd-kit/core, TanStack Query, date-fns.

**Nenhuma migration, nenhuma Edge Function** — plano 100% frontend.

---

### Task 1: Corrigir o tipo `DbLead` — adicionar campos reais do banco que faltam no TS

**Files:**
- Modify: `src/types/database.ts:207-210`

**Contexto:** Lido nesta sessão. O banco tem `radar_status`, `radar_monitor_id` (migration 191), `whatsapp_valid`, `whatsapp_validated_at` (migration 176), `processing_at` (migration 109) e `lgpd_erased_at` (migration 086) na tabela `leads`, mas a interface `DbLead` não os declara — código que já lê `radar_status` hoje (ex. `KanbanColumn.tsx`) faz isso sem tipo. As próximas fases vão exibir `radar_status` e `whatsapp_valid` no card, então o tipo precisa existir antes.

- [ ] **Step 1: Adicionar os campos faltantes**

Em `src/types/database.ts`, localizar (linha 207-210):

```typescript
  // Multi-usuário (migration 137)
  assigned_to: string | null
  created_by: string | null
  created_at: string
}
```

Substituir por:

```typescript
  // Multi-usuário (migration 137)
  assigned_to: string | null
  created_by: string | null
  // Radar de Oportunidades (migration 191)
  radar_status: 'pendente' | 'aceito' | 'arquivado' | null
  radar_monitor_id: string | null
  // Validação de WhatsApp (migration 176)
  whatsapp_valid: boolean | null
  whatsapp_validated_at: string | null
  // Lock de processamento assíncrono (migration 109)
  processing_at: string | null
  // LGPD — apagamento de dados (migration 086)
  lgpd_erased_at: string | null
  created_at: string
}
```

- [ ] **Step 2: Checar tipos**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros novos (adicionar campos a uma interface nunca quebra código que já compilava; só destrava novos usos).

- [ ] **Step 3: Commit**

```bash
git add src/types/database.ts
git commit -m "fix(pipeline): adiciona radar_status/whatsapp_valid/processing_at/lgpd_erased_at ao tipo DbLead"
```

---

### Task 2: Ampliar o `select` da coluna do Kanban

**Files:**
- Modify: `src/components/features/pipeline/KanbanColumn.tsx:34-37`

**Contexto:** Lido nesta sessão. O `select` hoje busca só os campos que o card atual mostra. As Fases 2+ vão exibir empresa/CNPJ, avaliação Google, categoria, site, WhatsApp validado, responsável, notas, opt-out e origem Radar — todos já existem no banco (mapeados na exploração), só faltam no `select`. Ampliar agora evita reabrir este arquivo em toda fase seguinte.

- [ ] **Step 1: Ampliar a string de `select`**

Em `src/components/features/pipeline/KanbanColumn.tsx`, localizar (linha 32-37):

```typescript
      let q = supabase
        .from('leads')
        .select(
          'id,name,email,phone,city,state,tags,status,lead_score,is_favorite,source,created_at,photo_url',
          { count: 'exact' }
        )
```

Substituir por:

```typescript
      let q = supabase
        .from('leads')
        .select(
          'id,name,email,phone,city,state,tags,status,lead_score,is_favorite,source,created_at,photo_url,' +
          'assigned_to,whatsapp_valid,company_name,cnpj,company_cnae,rating,review_count,category,website,' +
          'notes,unsubscribed_email,unsubscribed_whatsapp,consent_given,radar_status',
          { count: 'exact' }
        )
```

- [ ] **Step 2: Checar tipos**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros novos relacionados a `KanbanColumn.tsx` (o retorno já é castado `as DbLead[]`, e a Task 1 garante que todo campo agora selecionado existe no tipo).

- [ ] **Step 3: Commit**

```bash
git add src/components/features/pipeline/KanbanColumn.tsx
git commit -m "feat(pipeline): amplia select da coluna do kanban para os campos das proximas fases"
```

---

### Task 3: Extrair pedaços de card compartilhados (`LeadCardParts.tsx`) e refatorar `KanbanCard.tsx`

**Files:**
- Create: `src/components/features/pipeline/LeadCardParts.tsx`
- Modify: `src/components/features/pipeline/KanbanCard.tsx` (arquivo inteiro — `KanbanCard` e `KanbanCardOverlay`)

**Contexto:** Lido nesta sessão (arquivo completo, 222 linhas). Hoje `KanbanCard` e `KanbanCardOverlay` duplicam `SOURCE_CONFIG` + a lógica de exibir origem/contato/tags. Extrair pra um arquivo novo, puramente de apresentação (sem hooks de estado/drag), que a Task 4 (card mobile) também vai consumir.

- [ ] **Step 1: Criar `LeadCardParts.tsx`**

```typescript
import { MapPin, FileText, Clipboard, PencilLine, Envelope, Phone } from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { formatDistanceToNow } from 'date-fns'
import { ptBR } from 'date-fns/locale'

export const SOURCE_CONFIG: Record<string, { Icon: React.ElementType; label: string; color: string }> = {
  google_maps: { Icon: MapPin,      label: 'Google Maps', color: 'text-brand-cyan' },
  csv:         { Icon: FileText,    label: 'CSV',         color: 'text-muted-foreground' },
  form:        { Icon: Clipboard,   label: 'Formulário',  color: 'text-brand-blue' },
  manual:      { Icon: PencilLine,  label: 'Manual',      color: 'text-muted-foreground' },
}

export function SourceBadge({ source, iconSize = 10 }: { source: string; iconSize?: number }) {
  const src = SOURCE_CONFIG[source] ?? SOURCE_CONFIG.manual
  const { Icon } = src
  return (
    <div className="flex items-center gap-1 min-w-0">
      <Icon size={iconSize} className={`shrink-0 ${src.color}`} />
      <span className="text-[10px] text-muted-foreground truncate">{src.label}</span>
    </div>
  )
}

export function LeadContactInfo({ lead }: { lead: { city: string | null; state: string | null; email: string | null; phone: string | null } }) {
  return (
    <div className="space-y-0.5 mb-1.5">
      {(lead.city || lead.state) && (
        <p className="text-[10px] text-muted-foreground">
          {[lead.city, lead.state].filter(Boolean).join(', ')}
        </p>
      )}
      {lead.email && (
        <div className="flex items-center gap-1">
          <Envelope size={10} className="text-muted-foreground shrink-0" />
          <span className="text-[10px] text-muted-foreground truncate">{lead.email}</span>
        </div>
      )}
      {lead.phone && (
        <div className="flex items-center gap-1">
          <Phone size={10} className="text-muted-foreground shrink-0" />
          <span className="text-[10px] text-muted-foreground">{lead.phone}</span>
        </div>
      )}
    </div>
  )
}

export function LeadTagsFooter({ tags, createdAt }: { tags: string[]; createdAt: string }) {
  const visibleTags = tags.slice(0, 2)
  const extraTags = tags.length - 2
  const timeAgo = formatDistanceToNow(new Date(createdAt), { addSuffix: true, locale: ptBR })
  return (
    <div className="flex items-center justify-between gap-1.5 pt-1.5 border-t border-border/40">
      <div className="flex items-center gap-1 min-w-0 flex-wrap">
        {visibleTags.map(tag => (
          <Badge key={tag} variant="secondary" className="text-[9px] px-1 py-0 h-3.5 leading-none">
            {tag}
          </Badge>
        ))}
        {extraTags > 0 && (
          <span className="text-[9px] text-muted-foreground">+{extraTags}</span>
        )}
      </div>
      <span className="text-[9px] text-muted-foreground shrink-0 whitespace-nowrap">{timeAgo}</span>
    </div>
  )
}
```

- [ ] **Step 2: Refatorar `KanbanCard.tsx` pra usar os pedaços novos**

Substituir o **arquivo inteiro** de `src/components/features/pipeline/KanbanCard.tsx` por:

```typescript
import { useDraggable } from '@dnd-kit/core'
import { Envelope, Star, WhatsappLogo } from '@phosphor-icons/react'
import { LeadScoreBadge } from '@/components/features/leads/LeadScoreBadge'
import { SourceBadge, LeadContactInfo, LeadTagsFooter } from './LeadCardParts'
import type { DbLead } from '@/types/database'
import type { InfiniteData } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

type ColPage = { leads: DbLead[]; total: number }
type ColData = InfiniteData<ColPage>

interface KanbanCardProps {
  lead: DbLead
  stageColor: string
  onClick: (lead: DbLead) => void
  channels?: Set<string>
}

export function KanbanCard({ lead, stageColor, onClick, channels }: KanbanCardProps) {
  const qc = useQueryClient()
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: lead.id,
    data: { lead },
  })

  async function handleFavToggle(e: React.MouseEvent) {
    e.stopPropagation()
    const newFav = !lead.is_favorite

    // Otimismo: cards do kanban
    qc.setQueriesData<ColData>(
      { queryKey: ['pipeline'], type: 'active' },
      old => {
        if (!old) return old
        return {
          ...old,
          pages: old.pages.map(p => ({
            ...p,
            leads: p.leads.map(l => l.id === lead.id ? { ...l, is_favorite: newFav } : l),
          })),
        }
      }
    )

    // Otimismo: badge "Favoritos" na sidebar
    qc.setQueryData<number>(['leads-favorites-count', lead.org_id], old =>
      typeof old === 'number' ? Math.max(0, newFav ? old + 1 : old - 1) : old
    )

    try {
      await supabase.rpc('toggle_lead_favorite', { p_lead_id: lead.id })
      // Sincroniza contador com o servidor (pode ter divergido por corridas)
      qc.invalidateQueries({ queryKey: ['leads-favorites-count'] })
    } catch {
      // Rollback total
      qc.invalidateQueries({ queryKey: ['pipeline'] })
      qc.invalidateQueries({ queryKey: ['leads-favorites-count'] })
      toast.error('Erro ao atualizar favorito')
    }
  }

  // Ghost: estrutura esqueleto que acompanha a altura real do card
  if (isDragging) {
    return (
      <div
        ref={setNodeRef}
        {...attributes}
        {...listeners}
        className="rounded-lg border-2 border-dashed border-border/40 bg-muted/10 p-2.5"
      >
        <div className="flex items-center justify-between gap-1.5 mb-1.5">
          <div className="h-2.5 rounded-full bg-muted/50 w-14" />
          <div className="h-4 rounded bg-muted/50 w-8" />
        </div>
        <div className="h-3 rounded bg-muted/50 w-3/4 mb-1" />
        {(lead.email || lead.phone || lead.city) && (
          <div className="space-y-0.5 mb-1.5">
            {lead.city && <div className="h-2.5 rounded bg-muted/40 w-1/2" />}
            {lead.email && <div className="h-2.5 rounded bg-muted/40 w-2/3" />}
            {lead.phone && <div className="h-2.5 rounded bg-muted/40 w-1/2" />}
          </div>
        )}
        <div className="flex justify-between pt-1.5 border-t border-border/20">
          <div className="h-2.5 rounded-full bg-muted/40 w-10" />
          <div className="h-2.5 rounded bg-muted/40 w-14" />
        </div>
      </div>
    )
  }

  return (
    <div
      ref={setNodeRef}
      style={{ borderLeftColor: stageColor }}
      {...attributes}
      {...listeners}
      onClick={() => onClick(lead)}
      className={[
        'bg-card border border-border border-l-[3px] rounded-lg shadow-sm p-2.5',
        'cursor-grab active:cursor-grabbing select-none',
        'transition-shadow duration-200 hover:shadow-md hover:shadow-brand-cyan/10',
      ].join(' ')}
    >
      {/* Origem + Score + Favorito */}
      <div className="flex items-center justify-between gap-1.5 mb-1.5">
        <SourceBadge source={lead.source} />
        <div className="flex items-center gap-1 shrink-0">
          <LeadScoreBadge score={lead.lead_score} size="sm" />
          <button
            onClick={handleFavToggle}
            onPointerDown={e => e.stopPropagation()}
            className="p-0.5 rounded hover:bg-muted transition-colors"
            aria-label={lead.is_favorite ? 'Remover favorito' : 'Marcar favorito'}
          >
            <Star
              size={12}
              weight={lead.is_favorite ? 'fill' : 'regular'}
              className={lead.is_favorite ? 'text-amber-400' : 'text-muted-foreground hover:text-amber-400'}
            />
          </button>
        </div>
      </div>

      {/* Nome + canais de campanha */}
      <div className="flex items-center gap-1 mb-1 min-w-0">
        <p className="font-semibold text-[13px] text-foreground leading-snug line-clamp-1 flex-1 min-w-0">
          {lead.name}
        </p>
        {channels && channels.size > 0 && (
          <div className="flex items-center gap-0.5 shrink-0">
            {channels.has('email') && (
              <span title="Campanha de e-mail enviada">
                <Envelope size={11} weight="fill" className="text-brand-blue opacity-80" />
              </span>
            )}
            {channels.has('whatsapp') && (
              <span title="Campanha de WhatsApp enviada">
                <WhatsappLogo size={11} weight="fill" className="text-green-500 opacity-80" />
              </span>
            )}
          </div>
        )}
      </div>

      <LeadContactInfo lead={lead} />
      <LeadTagsFooter tags={lead.tags} createdAt={lead.created_at} />
    </div>
  )
}

// Versão overlay durante o drag — sem interação
export function KanbanCardOverlay({ lead, stageColor }: { lead: DbLead; stageColor: string }) {
  return (
    <div
      style={{ borderLeftColor: stageColor }}
      className="bg-card border border-border border-l-[3px] rounded-xl shadow-2xl p-3.5 rotate-2 w-72 opacity-95"
    >
      <div className="mb-2">
        <SourceBadge source={lead.source} iconSize={11} />
      </div>
      <p className="font-semibold text-sm text-foreground line-clamp-1">{lead.name}</p>
    </div>
  )
}
```

- [ ] **Step 3: Checar tipos**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros. O import `Badge` **não** é usado neste arquivo depois da refatoração (a lógica de tags foi movida pra `LeadTagsFooter`, que já importa `Badge` por conta própria em `LeadCardParts.tsx`) — por isso o código do Step 2 já **não inclui** o import de `Badge` em `KanbanCard.tsx`. Se `tsc` reportar qualquer import não usado, remover a linha correspondente.

- [ ] **Step 4: Verificação visual manual (sem servidor — leitura do diff)**

Confirmar por leitura que o card desktop resultante é visualmente idêntico ao anterior (mesmas classes Tailwind, mesma ordem de elementos) — a Task 3 é refatoração pura, zero mudança de comportamento ou visual.

- [ ] **Step 5: Commit**

```bash
git add src/components/features/pipeline/LeadCardParts.tsx src/components/features/pipeline/KanbanCard.tsx
git commit -m "refactor(pipeline): extrai SourceBadge/LeadContactInfo/LeadTagsFooter compartilhados de KanbanCard"
```

---

### Task 4: Refatorar o card mobile em `Pipeline.tsx` pra usar os mesmos pedaços

**Files:**
- Modify: `src/pages/Pipeline.tsx:1-3` (imports), `:96-138` (card mobile)

**Contexto:** Lido nesta sessão. O card mobile hoje mostra só nome + um chip de score ad-hoc (`cn(...)` com 3 faixas de cor hardcoded, diferente do `LeadScoreBadge` real) + telefone. Ao trocar pelos mesmos pedaços da Task 3 (+ o `LeadScoreBadge` real), o mobile passa a ter a mesma fonte de verdade visual que o desktop — base necessária pra Fase 2 (cards ricos) valer igualmente pros dois.

- [ ] **Step 1: Adicionar os imports novos**

Em `src/pages/Pipeline.tsx`, localizar a linha 1-3:

```typescript
import { useState, useEffect, useCallback } from 'react'
import { useQueryClient, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
```

Substituir por (adiciona 2 linhas de import, mantém o resto igual):

```typescript
import { useState, useEffect, useCallback } from 'react'
import { useQueryClient, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { LeadScoreBadge } from '@/components/features/leads/LeadScoreBadge'
import { SourceBadge, LeadContactInfo, LeadTagsFooter } from '@/components/features/pipeline/LeadCardParts'
```

- [ ] **Step 2: Substituir o card mobile**

Localizar (linha 96-138):

```typescript
      {leads.map((lead) => (
        <div key={lead.id} className="bg-card border rounded-xl p-4 shadow-sm">
          <div className="flex items-start justify-between gap-2 mb-1.5">
            <button
              onClick={() => onCardClick(lead)}
              className="font-semibold text-sm text-left hover:text-brand-blue transition-colors truncate max-w-[160px]"
            >
              {lead.name}
            </button>
            {lead.lead_score != null && (
              <span className={cn(
                'text-xs font-bold px-2 py-0.5 rounded-full flex-shrink-0',
                lead.lead_score >= 80 ? 'bg-green-100 text-green-700 dark:bg-green-950/40 dark:text-green-400' :
                lead.lead_score >= 50 ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400' :
                'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'
              )}>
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
                onClick={() => handleMove(lead, prevStage.status)}
                disabled={movingLeadId === lead.id}
                className="flex-1 text-xs font-semibold py-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors"
              >
                ← {prevStage.label}
              </button>
            )}
            {nextStage && (
              <button
                onClick={() => handleMove(lead, nextStage.status)}
                disabled={movingLeadId === lead.id}
                className="flex-1 text-xs font-semibold py-1.5 rounded-lg bg-green-100 dark:bg-green-950/40 text-green-700 dark:text-green-400 hover:bg-green-200 dark:hover:bg-green-950/60 transition-colors"
              >
                {nextStage.label} →
              </button>
            )}
          </div>
        </div>
      ))}
```

Substituir por (mesma lógica de mover, mesma estrutura de botões — só o corpo do card passa a usar os pedaços compartilhados):

```typescript
      {leads.map((lead) => (
        <div key={lead.id} className="bg-card border rounded-xl p-4 shadow-sm space-y-2">
          <div className="flex items-start justify-between gap-2">
            <button
              onClick={() => onCardClick(lead)}
              className="font-semibold text-sm text-left hover:text-brand-blue transition-colors truncate max-w-[160px]"
            >
              {lead.name}
            </button>
            <LeadScoreBadge score={lead.lead_score} size="sm" />
          </div>
          <SourceBadge source={lead.source} />
          <LeadContactInfo lead={lead} />
          <LeadTagsFooter tags={lead.tags} createdAt={lead.created_at} />
          <div className="flex gap-2 pt-1">
            {prevStage && (
              <button
                onClick={() => handleMove(lead, prevStage.status)}
                disabled={movingLeadId === lead.id}
                className="flex-1 text-xs font-semibold py-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors"
              >
                ← {prevStage.label}
              </button>
            )}
            {nextStage && (
              <button
                onClick={() => handleMove(lead, nextStage.status)}
                disabled={movingLeadId === lead.id}
                className="flex-1 text-xs font-semibold py-1.5 rounded-lg bg-green-100 dark:bg-green-950/40 text-green-700 dark:text-green-400 hover:bg-green-200 dark:hover:bg-green-950/60 transition-colors"
              >
                {nextStage.label} →
              </button>
            )}
          </div>
        </div>
      ))}
```

Nota: o mobile usa `select('*')` (linha 63 do mesmo arquivo, inalterada por esta task), então todos os campos de `LeadContactInfo`/`LeadTagsFooter` já estão disponíveis sem nenhuma mudança de query.

- [ ] **Step 3: Confirmar que `cn` ainda é necessário**

`cn` (de `@/lib/utils`) era usado na classe do chip de score removido **e** ainda é usado no botão de aba mobile (`className={cn(...)}`, por volta da linha 333, inalterado por esta task) — o import de `cn` **permanece** necessário. Não remover.

- [ ] **Step 4: Checar tipos e build**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Run: `npm run build`
Expected: ambos sem erros novos.

- [ ] **Step 5: Commit**

```bash
git add src/pages/Pipeline.tsx
git commit -m "refactor(pipeline): card mobile usa os mesmos SourceBadge/LeadContactInfo/LeadTagsFooter/LeadScoreBadge do desktop"
```

---

### Task 5: Verificação end-to-end (Playwright, org de teste)

**Files:** nenhum (só verificação).

- [ ] **Step 1: Verificação estática final**

Run: `npx tsc -p tsconfig.app.json --noEmit && npm run build`
Expected: ambos sem erros.

- [ ] **Step 2: Verificação visual/funcional via Playwright**

Na org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77`, logar em `/auth` e abrir `/pipeline`:
1. **Desktop (viewport ≥1024px):** confirmar que os cards renderizam igual a antes (origem, score, favorito, nome, localização/e-mail/telefone, tags, tempo relativo) — nenhuma mudança visual esperada nesta fase.
2. **Drag-and-drop:** arrastar um card entre colunas e confirmar que ainda move corretamente (o overlay durante o arraste continua aparecendo, o drop funciona, o status é persistido).
3. **Mobile (viewport <1024px, ou DevTools mobile emulation):** confirmar que o card mobile agora mostra o badge de origem, o `LeadScoreBadge` real (em vez do chip antigo), localização/e-mail/telefone e tags/tempo — e que os botões "← Anterior"/"Próximo →" continuam movendo o lead entre etapas.
4. Abrir o modal de detalhe (clique no card) e confirmar que ainda abre normalmente nos dois layouts.
5. Favoritar/desfavoritar um lead no desktop e confirmar que o toggle otimista continua funcionando.

---

## Riscos / atenção

- **Não** usar um componente único com prop `variant` que chame `useDraggable` condicionalmente — ver nota de arquitetura no topo. O card do board e o overlay ficam montados ao mesmo tempo durante um arraste; hooks de drag devem viver só onde cada um realmente precisa.
- `LeadCardParts.tsx` é puramente apresentacional (sem hooks de estado, sem chamadas ao Supabase) — mantê-lo assim facilita reuso nas próximas fases sem acoplar a lógica de favorito/drag/mover.
- Esta fase **não** adiciona nenhum campo novo visível (empresa, CNPJ, WhatsApp válido, etc.) — só prepara tipo + select + estrutura de componentes. A riqueza visual entra na Fase 2.
- Zero alteração de `status`, tags de IA, ou qualquer coisa tocada pelo qualificador de IA — confirmado pela exploração anterior como fora do escopo desta fase (é puramente display/estrutura de frontend).

## Verificação (resumo)

Estática (`tsc`/`build`) em cada task. Ao final: Playwright na org de teste confirmando paridade visual desktop + card mobile enriquecido com os mesmos pedaços + drag-and-drop e favorito intactos. Deploy (git push + Easypanel) só após confirmação explícita do usuário.
