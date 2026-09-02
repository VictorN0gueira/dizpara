# Pipeline / Kanban — Fase 2: Card Rico — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development para implementar tarefa a tarefa. Steps usam checkbox (`- [ ]`) para tracking.

**Goal:** Enriquecer o card do Kanban (desktop + mobile) com todos os dados que já existem no banco e já são buscados (Fase 1 ampliou o select) mas nunca são exibidos: avatar do lead, responsável (assignee), selo de robô quando qualificado pela IA, sinais de qualidade (WhatsApp válido, empresa/CNPJ, avaliação Google, categoria/site, origem Radar, notas), e uma barra de score.

**Architecture:** Continua a mesma base da Fase 1 — pedaços de apresentação puros em `LeadCardParts.tsx` (sem hooks), consumidos por `KanbanCard.tsx` (desktop) e pelo card mobile em `Pipeline.tsx`. O único hook novo é `useTeamMembers()`, chamado **uma vez** em `Pipeline.tsx` (não por card) e repassado como prop através de `KanbanBoard` → `KanbanColumn` → `KanbanCard` — resolver o membro responsável dentro de cada card individualmente reexecutaria a query múltiplas vezes.

**Tech Stack:** React + TypeScript (Vite), @phosphor-icons/react, TanStack Query.

**Nenhuma migration, nenhuma Edge Function** — 100% frontend. Nenhuma string de tag da IA é alterada (`qualificado-ia`/`descartado-ia`/`bot-detectado`/`lead-suspeito-ia` continuam exatamente como a IA escreve — só passam a ser detectadas/exibidas de forma diferente).

---

### Task 1: Novos pedaços em `LeadCardParts.tsx` — avatar, selo de IA, sinais de qualidade, barra de score

**Files:**
- Modify: `src/components/features/pipeline/LeadCardParts.tsx` (adiciona ao final do arquivo; NÃO remove nada existente)

**Contexto:** Lido nesta sessão (68 linhas atuais: `SOURCE_CONFIG`, `SourceBadge`, `LeadContactInfo`, `LeadTagsFooter`). Esta task só adiciona pedaços novos e ajusta `LeadTagsFooter` pra não duplicar as tags de IA (que passam a ser representadas pelo selo de robô).

- [ ] **Step 1: Ampliar os imports do topo do arquivo**

Localizar (linha 1-4):

```typescript
import { MapPin, FileText, Clipboard, PencilLine, Envelope, Phone } from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { formatDistanceToNow } from 'date-fns'
import { ptBR } from 'date-fns/locale'
```

Substituir por:

```typescript
import { MapPin, FileText, Clipboard, PencilLine, Envelope, Phone, Robot, Buildings, Globe, NotePencil, BellSlash, Radar as RadarIcon, Star, WhatsappLogo } from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar'
import { getInitials } from '@/lib/utils'
import { scoreTier, TIER_META } from '@/lib/leadScoring'
import { formatDistanceToNow } from 'date-fns'
import { ptBR } from 'date-fns/locale'
```

Nota: `Radar` é importado com alias `RadarIcon` pra não colidir com nenhum nome de variável/tipo no arquivo. Se `deno`/`tsc` reportar que algum desses nomes de ícone não existe na versão instalada de `@phosphor-icons/react`, substituir pelo ícone mais próximo disponível (ex.: `Building` no singular) e registrar a troca no relatório — não bloquear a task por isso.

- [ ] **Step 2: Ajustar `LeadTagsFooter` pra não duplicar as tags de IA**

Localizar (linha 48-67, função completa):

```typescript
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

Substituir por (mesma lógica, só filtrando as chaves que existem em `AI_TAG_META`, definido no Step 3 abaixo — a ordem de declaração no arquivo não importa em TypeScript/JS pra `const` no mesmo módulo, mas para clareza o `AI_TAG_META` fica declarado ANTES desta função no arquivo final; escreva `LeadTagsFooter` normalmente aqui e o `AI_TAG_META` no Step 3 acima dele):

```typescript
export function LeadTagsFooter({ tags, createdAt }: { tags: string[]; createdAt: string }) {
  // Tags da IA (qualificado-ia, etc.) já são representadas pelo AiQualifierBadge —
  // escondidas aqui pra não aparecer duplicado. Nunca altera a string da tag em si.
  const displayTags = tags.filter(t => !(t in AI_TAG_META))
  const visibleTags = displayTags.slice(0, 2)
  const extraTags = displayTags.length - 2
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

- [ ] **Step 3: Adicionar `AI_TAG_META` + `AiQualifierBadge` ANTES da função `LeadTagsFooter`**

Ainda em `LeadCardParts.tsx`, imediatamente **antes** da linha `export function LeadTagsFooter(...)` (ou seja, entre `LeadContactInfo` e `LeadTagsFooter`), inserir:

```typescript
// Tags que o qualificador de IA escreve (supabase/functions/trigger-processor/index.ts) —
// strings fixas, NUNCA alterar aqui. O valor é só um rótulo amigável pro tooltip.
export const AI_TAG_META: Record<string, string> = {
  'qualificado-ia': 'Qualificado pela IA',
  'descartado-ia': 'Descartado pela IA',
  'bot-detectado': 'Bot detectado pela IA',
  'lead-suspeito-ia': 'Suspeito segundo a IA',
}

export function AiQualifierBadge({ tags }: { tags: string[] }) {
  const aiTag = tags.find(t => t in AI_TAG_META)
  if (!aiTag) return null
  return (
    <span
      title={AI_TAG_META[aiTag]}
      className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-violet-100 dark:bg-violet-950/50 shrink-0"
    >
      <Robot size={10} weight="fill" className="text-violet-600 dark:text-violet-400" />
    </span>
  )
}
```

- [ ] **Step 4: Adicionar `LeadAvatar`, `LeadQualitySignals` e `LeadScoreBar` ao final do arquivo**

No final de `LeadCardParts.tsx` (depois de `LeadTagsFooter`), adicionar:

```typescript
export function LeadAvatar({ photoUrl, name, size = 22 }: { photoUrl: string | null; name: string; size?: number }) {
  const isValidUrl = !!photoUrl && /^https?:\/\//.test(photoUrl)
  return (
    <Avatar style={{ width: size, height: size }} className="shrink-0">
      {isValidUrl && <AvatarImage src={photoUrl!} alt={name} className="object-cover" />}
      <AvatarFallback className="bg-gradient-to-br from-brand-navy to-brand-blue text-white font-bold text-[9px]">
        {getInitials(name)}
      </AvatarFallback>
    </Avatar>
  )
}

interface LeadQualitySignalsData {
  whatsapp_valid: boolean | null
  company_name: string | null
  cnpj: string | null
  rating: number | null
  review_count: number | null
  category: string | null
  website: string | null
  notes: string | null
  radar_status: 'pendente' | 'aceito' | 'arquivado' | null
  unsubscribed_email: boolean
  unsubscribed_whatsapp: boolean
}

export function LeadQualitySignals({ lead }: { lead: LeadQualitySignalsData }) {
  const hasCompany = !!(lead.company_name || lead.cnpj)
  const hasWebsite = !!lead.website && /^https?:\/\//.test(lead.website)
  const isOptedOut = lead.unsubscribed_email || lead.unsubscribed_whatsapp
  const hasAny = lead.radar_status === 'aceito' || lead.whatsapp_valid != null || hasCompany ||
    lead.rating != null || !!lead.category || hasWebsite || !!lead.notes || isOptedOut

  if (!hasAny) return null

  return (
    <div className="flex items-center gap-1.5 flex-wrap mb-1.5 text-[10px]">
      {lead.radar_status === 'aceito' && (
        <span
          title="Encontrado pelo Radar de Oportunidades"
          className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-fuchsia-100 dark:bg-fuchsia-950/40 text-fuchsia-700 dark:text-fuchsia-400"
        >
          <RadarIcon size={9} /> Radar
        </span>
      )}
      {lead.whatsapp_valid === true && (
        <span title="WhatsApp válido" className="text-green-600 dark:text-green-400">
          <WhatsappLogo size={11} weight="fill" />
        </span>
      )}
      {lead.whatsapp_valid === false && (
        <span title="WhatsApp inválido" className="text-red-400">
          <WhatsappLogo size={11} />
        </span>
      )}
      {hasCompany && (
        <span
          title={lead.cnpj ?? undefined}
          className="inline-flex items-center gap-0.5 text-muted-foreground truncate max-w-[100px]"
        >
          <Buildings size={10} className="shrink-0" /> {lead.company_name ?? lead.cnpj}
        </span>
      )}
      {lead.rating != null && (
        <span className="inline-flex items-center gap-0.5 text-amber-500">
          <Star size={9} weight="fill" /> {lead.rating.toFixed(1)}
          {lead.review_count != null && ` (${lead.review_count})`}
        </span>
      )}
      {lead.category && (
        <Badge variant="outline" className="text-[9px] px-1 py-0 h-3.5 leading-none">
          {lead.category}
        </Badge>
      )}
      {hasWebsite && (
        <a
          href={lead.website!}
          target="_blank"
          rel="noopener noreferrer"
          onClick={e => e.stopPropagation()}
          onPointerDown={e => e.stopPropagation()}
          title={lead.website ?? undefined}
          className="text-brand-blue hover:opacity-70"
        >
          <Globe size={10} />
        </a>
      )}
      {lead.notes && (
        <span title="Tem anotação">
          <NotePencil size={10} className="text-muted-foreground" />
        </span>
      )}
      {isOptedOut && (
        <span title="Descadastrado — não perturbe" className="inline-flex items-center gap-0.5 text-red-500">
          <BellSlash size={10} /> Opt-out
        </span>
      )}
    </div>
  )
}

export function LeadScoreBar({ score }: { score: number | null }) {
  const tier = scoreTier(score)
  const pct = Math.max(0, Math.min(100, score ?? 0))
  return (
    <div className="h-1 w-full rounded-full bg-muted overflow-hidden mt-1.5">
      <div className={`h-full rounded-full ${TIER_META[tier].bar}`} style={{ width: `${pct}%` }} />
    </div>
  )
}
```

- [ ] **Step 5: Checar tipos**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros. Se algum nome de ícone do Step 1 não existir na versão instalada, o erro aponta exatamente qual — trocar pelo mais próximo disponível e checar de novo.

- [ ] **Step 6: Commit**

```bash
git add src/components/features/pipeline/LeadCardParts.tsx
git commit -m "feat(pipeline): adiciona LeadAvatar, AiQualifierBadge, LeadQualitySignals e LeadScoreBar compartilhados"
```

---

### Task 2: Responsável (assignee) — buscar uma vez, repassar por prop, exibir no desktop e no mobile

**Files:**
- Modify: `src/pages/Pipeline.tsx` (imports, `Pipeline()`, `MobilePipelineColumn`)
- Modify: `src/components/features/pipeline/KanbanBoard.tsx` (prop `teamMembers`)
- Modify: `src/components/features/pipeline/KanbanColumn.tsx` (prop `teamMembers`, resolve por lead)
- Modify: `src/components/features/pipeline/KanbanCard.tsx` (prop `assignedMember`, render)

**Contexto:** Lido nesta sessão (todos os 4 arquivos, estado atual pós-Fase-1). `useTeamMembers()` já existe (`src/hooks/useTeamMembers.ts`) e já é usado no mesmo padrão em `Leads.tsx`. Chamar **uma vez** em `Pipeline()` e repassar como prop evita que cada card refaça a mesma query.

- [ ] **Step 1: `Pipeline.tsx` — buscar `teamMembers` uma vez e repassar**

Localizar o bloco de imports (linha 1-19) — ao final dele, adicionar 2 linhas novas e ampliar a linha de tipos:

```typescript
import { useState, useEffect, useCallback } from 'react'
import { useQueryClient, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { LeadScoreBadge } from '@/components/features/leads/LeadScoreBadge'
import { SourceBadge, LeadContactInfo, LeadTagsFooter } from '@/components/features/pipeline/LeadCardParts'
import { MagnifyingGlass, Gear, UserPlus } from '@phosphor-icons/react'
import { cn } from '@/lib/utils'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { CustomSelect, type SelectOption } from '@/components/ui/custom-select'
import { KanbanBoard, type PipelineStage } from '@/components/features/pipeline/KanbanBoard'
import { PipelineStagesSheet } from '@/components/features/pipeline/PipelineStagesSheet'
import { LeadDetailModal } from '@/components/features/leads/LeadDetailModal'
import { LeadFormModal } from '@/components/features/leads/LeadFormModal'
import { useOrg } from '@/contexts/OrgContext'
import { supabase } from '@/lib/supabase'
import { fetchAllOrgTags } from '@/lib/tags'
import type { DbLead, LeadStatus } from '@/types/database'
import { invalidateLeads } from '@/lib/invalidate'
```

Substituir por:

```typescript
import { useState, useEffect, useCallback } from 'react'
import { useQueryClient, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { LeadScoreBadge } from '@/components/features/leads/LeadScoreBadge'
import { SourceBadge, LeadContactInfo, LeadTagsFooter } from '@/components/features/pipeline/LeadCardParts'
import { MemberAvatar } from '@/components/ui/MemberAvatar'
import { useTeamMembers } from '@/hooks/useTeamMembers'
import { MagnifyingGlass, Gear, UserPlus } from '@phosphor-icons/react'
import { cn } from '@/lib/utils'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { CustomSelect, type SelectOption } from '@/components/ui/custom-select'
import { KanbanBoard, type PipelineStage } from '@/components/features/pipeline/KanbanBoard'
import { PipelineStagesSheet } from '@/components/features/pipeline/PipelineStagesSheet'
import { LeadDetailModal } from '@/components/features/leads/LeadDetailModal'
import { LeadFormModal } from '@/components/features/leads/LeadFormModal'
import { useOrg } from '@/contexts/OrgContext'
import { supabase } from '@/lib/supabase'
import { fetchAllOrgTags } from '@/lib/tags'
import type { DbLead, DbOrgMember, LeadStatus } from '@/types/database'
import { invalidateLeads } from '@/lib/invalidate'
```

- [ ] **Step 2: `MobilePipelineColumnProps` — adicionar `teamMembers`**

Localizar:

```typescript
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
```

Substituir por:

```typescript
interface MobilePipelineColumnProps {
  stage: PipelineStage
  stages: PipelineStage[]
  orgId: string
  search: string
  tagFilter: string
  minScore: number
  teamMembers: DbOrgMember[]
  onCardClick: (lead: DbLead) => void
  onAddLead: (status: LeadStatus) => void
  onMove: (lead: DbLead, newStatus: LeadStatus) => void
}

function MobilePipelineColumn({
  stage, stages, orgId, search, tagFilter, minScore, teamMembers,
  onCardClick, onAddLead, onMove,
}: MobilePipelineColumnProps) {
```

- [ ] **Step 3: Resolver `assignedMember` por lead e exibir no card mobile**

Localizar o `.map()` do card mobile:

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
```

Substituir por (só a abertura do map + o topo do card mudam; o resto do card e o fechamento continuam idênticos — ver Step 4):

```typescript
      {leads.map((lead) => {
        const assignedMember = teamMembers.find(m => m.id === lead.assigned_to) ?? null
        return (
        <div key={lead.id} className="bg-card border rounded-xl p-4 shadow-sm space-y-2">
          <div className="flex items-start justify-between gap-2">
            <button
              onClick={() => onCardClick(lead)}
              className="font-semibold text-sm text-left hover:text-brand-blue transition-colors truncate max-w-[160px]"
            >
              {lead.name}
            </button>
            <div className="flex items-center gap-1 shrink-0">
              {assignedMember && (
                <MemberAvatar name={assignedMember.name} avatarUrl={assignedMember.avatar_url} size="xs" />
              )}
              <LeadScoreBadge score={lead.lead_score} size="sm" />
            </div>
          </div>
          <SourceBadge source={lead.source} />
          <LeadContactInfo lead={lead} />
          <LeadTagsFooter tags={lead.tags} createdAt={lead.created_at} />
          <div className="flex gap-2 pt-1">
```

- [ ] **Step 4: Fechar o `.map()` com a chave/parêntese extra**

Localizar o fechamento do card mobile (imediatamente depois dos botões de mover, ainda dentro do mesmo `.map()`):

```typescript
            )}
          </div>
        </div>
      ))}
```

Substituir por (fecha o `return (` e a função de callback abertos no Step 3):

```typescript
            )}
          </div>
        </div>
        )
      })}
```

- [ ] **Step 5: Buscar `teamMembers` uma vez em `Pipeline()` e repassar pros dois boards**

Dentro de `export default function Pipeline()`, localizar:

```typescript
export default function Pipeline() {
  const { org } = useOrg()
  const qc = useQueryClient()
```

Substituir por:

```typescript
export default function Pipeline() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const { data: teamMembers = [] } = useTeamMembers()
```

Depois, localizar a chamada de `<MobilePipelineColumn>`:

```typescript
          <MobilePipelineColumn
            stage={(stages ?? DEFAULT_STAGES).find(s => s.status === activeTab) ?? DEFAULT_STAGES[0]}
            stages={stages ?? DEFAULT_STAGES}
            orgId={org.id}
            search={debouncedSearch}
            tagFilter={tagFilter === 'all' ? '' : tagFilter}
            minScore={Number(minScore)}
            onCardClick={handleCardClick}
            onAddLead={handleAddLead}
            onMove={moveLead}
          />
```

Substituir por (adiciona `teamMembers={teamMembers}`):

```typescript
          <MobilePipelineColumn
            stage={(stages ?? DEFAULT_STAGES).find(s => s.status === activeTab) ?? DEFAULT_STAGES[0]}
            stages={stages ?? DEFAULT_STAGES}
            orgId={org.id}
            search={debouncedSearch}
            tagFilter={tagFilter === 'all' ? '' : tagFilter}
            minScore={Number(minScore)}
            teamMembers={teamMembers}
            onCardClick={handleCardClick}
            onAddLead={handleAddLead}
            onMove={moveLead}
          />
```

E a chamada de `<KanbanBoard>`:

```typescript
        <KanbanBoard
          stages={stages ?? DEFAULT_STAGES}
          orgId={org.id}
          search={debouncedSearch}
          tagFilter={tagFilter === 'all' ? '' : tagFilter}
          minScore={Number(minScore)}
          onCardClick={handleCardClick}
          onAddLead={handleAddLead}
        />
```

Substituir por (adiciona `teamMembers={teamMembers}`):

```typescript
        <KanbanBoard
          stages={stages ?? DEFAULT_STAGES}
          orgId={org.id}
          search={debouncedSearch}
          tagFilter={tagFilter === 'all' ? '' : tagFilter}
          minScore={Number(minScore)}
          teamMembers={teamMembers}
          onCardClick={handleCardClick}
          onAddLead={handleAddLead}
        />
```

- [ ] **Step 6: `KanbanBoard.tsx` — repassar `teamMembers` pra cada coluna**

Em `src/components/features/pipeline/KanbanBoard.tsx`, localizar o import de tipos:

```typescript
import type { DbLead, LeadStatus } from '@/types/database'
```

Substituir por:

```typescript
import type { DbLead, DbOrgMember, LeadStatus } from '@/types/database'
```

Localizar a interface e a assinatura da função:

```typescript
interface KanbanBoardProps {
  stages: PipelineStage[]
  orgId: string
  search: string
  tagFilter: string
  minScore: number
  onCardClick: (lead: DbLead) => void
  onAddLead: (status: LeadStatus) => void
}

export function KanbanBoard({
  stages, orgId, search, tagFilter, minScore, onCardClick, onAddLead,
}: KanbanBoardProps) {
```

Substituir por:

```typescript
interface KanbanBoardProps {
  stages: PipelineStage[]
  orgId: string
  search: string
  tagFilter: string
  minScore: number
  teamMembers: DbOrgMember[]
  onCardClick: (lead: DbLead) => void
  onAddLead: (status: LeadStatus) => void
}

export function KanbanBoard({
  stages, orgId, search, tagFilter, minScore, teamMembers, onCardClick, onAddLead,
}: KanbanBoardProps) {
```

Localizar onde `<KanbanColumn>` é renderizado dentro do `.map(stage => ...)`:

```typescript
          <KanbanColumn
            key={stage.status}
            stage={stage}
            orgId={orgId}
            search={search}
            tagFilter={tagFilter}
            minScore={minScore}
            onCardClick={onCardClick}
            onAddLead={onAddLead}
          />
```

Substituir por:

```typescript
          <KanbanColumn
            key={stage.status}
            stage={stage}
            orgId={orgId}
            search={search}
            tagFilter={tagFilter}
            minScore={minScore}
            teamMembers={teamMembers}
            onCardClick={onCardClick}
            onAddLead={onAddLead}
          />
```

- [ ] **Step 7: `KanbanColumn.tsx` — receber `teamMembers`, resolver por lead, repassar pro `KanbanCard`**

Em `src/components/features/pipeline/KanbanColumn.tsx`, localizar:

```typescript
import type { DbLead, LeadStatus } from '@/types/database'
```

Substituir por:

```typescript
import type { DbLead, DbOrgMember, LeadStatus } from '@/types/database'
```

Localizar a interface e a assinatura:

```typescript
interface KanbanColumnProps {
  stage: PipelineStage
  orgId: string
  search: string
  tagFilter: string
  minScore: number
  onCardClick: (lead: DbLead) => void
  onAddLead: (status: LeadStatus) => void
}

export function KanbanColumn({
  stage, orgId, search, tagFilter, minScore, onCardClick, onAddLead,
}: KanbanColumnProps) {
```

Substituir por:

```typescript
interface KanbanColumnProps {
  stage: PipelineStage
  orgId: string
  search: string
  tagFilter: string
  minScore: number
  teamMembers: DbOrgMember[]
  onCardClick: (lead: DbLead) => void
  onAddLead: (status: LeadStatus) => void
}

export function KanbanColumn({
  stage, orgId, search, tagFilter, minScore, teamMembers, onCardClick, onAddLead,
}: KanbanColumnProps) {
```

Localizar o `.map(lead => ...)` que renderiza `<KanbanCard>`:

```typescript
            {leads.map(lead => (
              <KanbanCard
                key={lead.id}
                lead={lead}
                stageColor={stage.color}
                onClick={onCardClick}
                channels={channelMap.get(lead.id)}
              />
            ))}
```

Substituir por:

```typescript
            {leads.map(lead => (
              <KanbanCard
                key={lead.id}
                lead={lead}
                stageColor={stage.color}
                onClick={onCardClick}
                channels={channelMap.get(lead.id)}
                assignedMember={teamMembers.find(m => m.id === lead.assigned_to) ?? null}
              />
            ))}
```

- [ ] **Step 8: `KanbanCard.tsx` — aceitar e exibir `assignedMember`**

Em `src/components/features/pipeline/KanbanCard.tsx`, localizar:

```typescript
import { useDraggable } from '@dnd-kit/core'
import { Envelope, Star, WhatsappLogo } from '@phosphor-icons/react'
import { LeadScoreBadge } from '@/components/features/leads/LeadScoreBadge'
import { SourceBadge, LeadContactInfo, LeadTagsFooter } from './LeadCardParts'
import type { DbLead } from '@/types/database'
```

Substituir por:

```typescript
import { useDraggable } from '@dnd-kit/core'
import { Envelope, Star, WhatsappLogo } from '@phosphor-icons/react'
import { LeadScoreBadge } from '@/components/features/leads/LeadScoreBadge'
import { MemberAvatar } from '@/components/ui/MemberAvatar'
import { SourceBadge, LeadContactInfo, LeadTagsFooter } from './LeadCardParts'
import type { DbLead, DbOrgMember } from '@/types/database'
```

Localizar a interface e a assinatura da função:

```typescript
interface KanbanCardProps {
  lead: DbLead
  stageColor: string
  onClick: (lead: DbLead) => void
  channels?: Set<string>
}

export function KanbanCard({ lead, stageColor, onClick, channels }: KanbanCardProps) {
```

Substituir por:

```typescript
interface KanbanCardProps {
  lead: DbLead
  stageColor: string
  onClick: (lead: DbLead) => void
  channels?: Set<string>
  assignedMember?: DbOrgMember | null
}

export function KanbanCard({ lead, stageColor, onClick, channels, assignedMember = null }: KanbanCardProps) {
```

Localizar o cluster direito do topo do card (Score + Favorito):

```typescript
        <div className="flex items-center gap-1 shrink-0">
          <LeadScoreBadge score={lead.lead_score} size="sm" />
          <button
```

Substituir por:

```typescript
        <div className="flex items-center gap-1 shrink-0">
          {assignedMember && (
            <MemberAvatar name={assignedMember.name} avatarUrl={assignedMember.avatar_url} size="xs" />
          )}
          <LeadScoreBadge score={lead.lead_score} size="sm" />
          <button
```

- [ ] **Step 9: Checar tipos**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros — a cadeia de props (`Pipeline` → `KanbanBoard`/`MobilePipelineColumn` → `KanbanColumn` → `KanbanCard`) precisa tipar sem buracos.

- [ ] **Step 10: Commit**

```bash
git add src/pages/Pipeline.tsx src/components/features/pipeline/KanbanBoard.tsx src/components/features/pipeline/KanbanColumn.tsx src/components/features/pipeline/KanbanCard.tsx
git commit -m "feat(pipeline): busca membros da org uma vez e exibe avatar do responsavel no card (desktop+mobile)"
```

---

### Task 3: Montar o card rico no desktop (`KanbanCard.tsx`)

**Files:**
- Modify: `src/components/features/pipeline/KanbanCard.tsx` (só o `return (...)` principal — o ramo `isDragging` e `KanbanCardOverlay` não mudam)

**Contexto:** Depende das Tasks 1 e 2 já mescladas. Monta `LeadAvatar`, `AiQualifierBadge`, `LeadQualitySignals` e `LeadScoreBar` no card, além do que a Task 2 já deixou (avatar do responsável).

- [ ] **Step 1: Ampliar o import de `LeadCardParts`**

Localizar:

```typescript
import { SourceBadge, LeadContactInfo, LeadTagsFooter } from './LeadCardParts'
```

Substituir por:

```typescript
import { SourceBadge, LeadContactInfo, LeadTagsFooter, LeadAvatar, AiQualifierBadge, LeadQualitySignals, LeadScoreBar } from './LeadCardParts'
```

- [ ] **Step 2: Montar o card rico**

Localizar o `return (...)` principal (o ramo de não-arraste, já com o `assignedMember` da Task 2):

```typescript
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
          {assignedMember && (
            <MemberAvatar name={assignedMember.name} avatarUrl={assignedMember.avatar_url} size="xs" />
          )}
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
```

Substituir por (adiciona `LeadAvatar` na linha do nome, `AiQualifierBadge` ao lado da origem, `LeadQualitySignals` entre o nome e o contato, e `LeadScoreBar` no final):

```typescript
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
      {/* Origem + selo de IA + Score + Favorito */}
      <div className="flex items-center justify-between gap-1.5 mb-1.5">
        <div className="flex items-center gap-1 min-w-0">
          <SourceBadge source={lead.source} />
          <AiQualifierBadge tags={lead.tags} />
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {assignedMember && (
            <MemberAvatar name={assignedMember.name} avatarUrl={assignedMember.avatar_url} size="xs" />
          )}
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

      {/* Avatar + Nome + canais de campanha */}
      <div className="flex items-center gap-1.5 mb-1 min-w-0">
        <LeadAvatar photoUrl={lead.photo_url} name={lead.name} size={20} />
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

      <LeadQualitySignals lead={lead} />
      <LeadContactInfo lead={lead} />
      <LeadTagsFooter tags={lead.tags} createdAt={lead.created_at} />
      <LeadScoreBar score={lead.lead_score} />
    </div>
  )
}
```

- [ ] **Step 3: Checar tipos**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: sem erros. `LeadQualitySignals` recebe `lead` (tipo `DbLead`, que já tem todos os campos exigidos pela interface `LeadQualitySignalsData` — confirmado na Task 1 desta fase).

- [ ] **Step 4: Commit**

```bash
git add src/components/features/pipeline/KanbanCard.tsx
git commit -m "feat(pipeline): monta o card rico no desktop (avatar, selo de IA, sinais de qualidade, barra de score)"
```

---

### Task 4: Montar o card rico no mobile (`Pipeline.tsx`)

**Files:**
- Modify: `src/pages/Pipeline.tsx` (só o corpo do card dentro de `MobilePipelineColumn`, que a Task 2 já deixou com `assignedMember` resolvido)

**Contexto:** Depende da Task 2 (já resolve `assignedMember` e já importa `LeadScoreBadge`/`SourceBadge`/`LeadContactInfo`/`LeadTagsFooter`/`MemberAvatar`). Só falta importar e montar `LeadAvatar`/`AiQualifierBadge`/`LeadQualitySignals`/`LeadScoreBar`, mesma composição do desktop (Task 3), adaptada à densidade mobile.

- [ ] **Step 1: Ampliar o import de `LeadCardParts`**

Localizar (já modificado pela Task 2):

```typescript
import { SourceBadge, LeadContactInfo, LeadTagsFooter } from '@/components/features/pipeline/LeadCardParts'
```

Substituir por:

```typescript
import { SourceBadge, LeadContactInfo, LeadTagsFooter, LeadAvatar, AiQualifierBadge, LeadQualitySignals, LeadScoreBar } from '@/components/features/pipeline/LeadCardParts'
```

- [ ] **Step 2: Montar o card mobile rico**

Localizar o corpo do card (já com o `assignedMember` e o `return (` extra da Task 2):

```typescript
        <div key={lead.id} className="bg-card border rounded-xl p-4 shadow-sm space-y-2">
          <div className="flex items-start justify-between gap-2">
            <button
              onClick={() => onCardClick(lead)}
              className="font-semibold text-sm text-left hover:text-brand-blue transition-colors truncate max-w-[160px]"
            >
              {lead.name}
            </button>
            <div className="flex items-center gap-1 shrink-0">
              {assignedMember && (
                <MemberAvatar name={assignedMember.name} avatarUrl={assignedMember.avatar_url} size="xs" />
              )}
              <LeadScoreBadge score={lead.lead_score} size="sm" />
            </div>
          </div>
          <SourceBadge source={lead.source} />
          <LeadContactInfo lead={lead} />
          <LeadTagsFooter tags={lead.tags} createdAt={lead.created_at} />
          <div className="flex gap-2 pt-1">
```

Substituir por (adiciona `LeadAvatar` + `AiQualifierBadge` na linha do nome, `LeadQualitySignals` antes do contato, `LeadScoreBar` depois das tags):

```typescript
        <div key={lead.id} className="bg-card border rounded-xl p-4 shadow-sm space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <LeadAvatar photoUrl={lead.photo_url} name={lead.name} size={24} />
              <button
                onClick={() => onCardClick(lead)}
                className="font-semibold text-sm text-left hover:text-brand-blue transition-colors truncate max-w-[140px]"
              >
                {lead.name}
              </button>
              <AiQualifierBadge tags={lead.tags} />
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {assignedMember && (
                <MemberAvatar name={assignedMember.name} avatarUrl={assignedMember.avatar_url} size="xs" />
              )}
              <LeadScoreBadge score={lead.lead_score} size="sm" />
            </div>
          </div>
          <SourceBadge source={lead.source} />
          <LeadQualitySignals lead={lead} />
          <LeadContactInfo lead={lead} />
          <LeadTagsFooter tags={lead.tags} createdAt={lead.created_at} />
          <LeadScoreBar score={lead.lead_score} />
          <div className="flex gap-2 pt-1">
```

- [ ] **Step 3: Checar tipos e build**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Run: `npm run build`
Expected: ambos sem erros novos. O mobile usa `select('*')` (inalterado desde a Fase 1), então todo campo lido por `LeadQualitySignals`/`LeadAvatar` já está disponível.

- [ ] **Step 4: Commit**

```bash
git add src/pages/Pipeline.tsx
git commit -m "feat(pipeline): monta o card rico no mobile (avatar, selo de IA, sinais de qualidade, barra de score)"
```

---

### Task 5: Verificação end-to-end (Playwright, org de teste)

**Files:** nenhum (só verificação).

- [ ] **Step 1: Verificação estática final**

Run: `npx tsc -p tsconfig.app.json --noEmit && npm run build`
Expected: ambos sem erros.

- [ ] **Step 2: Verificação visual/funcional via Playwright (dev server local, login real)**

Em `/pipeline`, org de teste ou a própria org do usuário:
1. **Card com dados ricos**: encontrar (ou criar via SQL de teste) um lead com `photo_url`, `assigned_to`, `whatsapp_valid=true`, `company_name`/`cnpj`, `rating`, `category`, `website`, `notes`, e uma tag de IA (`qualificado-ia`) — confirmar que TODOS os sinais aparecem: avatar da foto, avatar do responsável, selo de robô com tooltip, WhatsApp válido, empresa, estrelas de avaliação, categoria, ícone de site (clicável, abre em nova aba, não dispara o clique→detalhe do card), ícone de nota, e a barra de score na cor certa (verde/quente, amarelo/morno, azul/frio conforme o valor).
2. **Card sem nenhum dado extra** (ex.: lead manual simples, sem foto/empresa/etc.): confirmar que nada quebra — os componentes condicionais somem de vez (`LeadQualitySignals` retorna `null`), sem espaço vazio estranho.
3. **Confirmar que a tag de IA não aparece duplicada**: um lead com `qualificado-ia` deve mostrar o selo de robô, mas **não** repetir "qualificado-ia" como chip de texto no rodapé de tags.
4. **Mobile**: repetir a checagem 1-3 na largura mobile (<1024px) — mesmos sinais, mesma ausência de duplicação.
5. **Regressão**: confirmar que favoritar, abrir o detalhe (clique no card) e mover entre colunas (desktop drag + mobile setas) continuam funcionando exatamente como na Fase 1.

---

## Riscos / atenção

- **Nomes de ícone do Phosphor** usados nesta fase (`Robot`, `Buildings`, `Globe`, `NotePencil`, `BellSlash`, `Radar`) devem existir na versão instalada — `tsc` denuncia na hora se algum não existir; trocar pelo mais próximo e seguir.
- **`AI_TAG_META`** é só um dicionário de rótulos amigáveis pro tooltip — as chaves (`qualificado-ia`, etc.) são as strings reais que a IA escreve e **nunca** devem ser alteradas aqui.
- **`useTeamMembers()` chamado uma única vez** em `Pipeline()` — nunca dentro de `KanbanCard`/`MobilePipelineColumn` por lead (evita N chamadas da mesma query).
- Link de site (`LeadQualitySignals`) sempre valida `^https?:\/\//` antes de renderizar `<a href>` — nunca confiar em `website` cru do banco (pode ter vindo de scraping/CSV).
- Nenhuma alteração em `KanbanBoard.tsx`'s lógica de drag (`handleDragEnd`) — só a prop `teamMembers` passando por ele pra chegar em `KanbanColumn`.

## Verificação (resumo)

Estática (`tsc`/`build`) em cada task. Ao final: Playwright confirmando todos os sinais novos aparecendo condicionalmente sem duplicar tags de IA, paridade desktop/mobile, e zero regressão nas interações da Fase 1 (favoritar, detalhe, mover). Deploy (git push + Easypanel) só após confirmação explícita do usuário — nenhuma fase deste plano foi deployada ainda.
