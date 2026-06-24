# Node Redesign — Glass Morphism Dual-Theme Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesenhar todos os 7 nodes do editor de fluxo com glass morphism, suporte dual-theme (light/dark), e mais informação visual no canvas.

**Architecture:** Criar um componente `NodeCard` compartilhado com design glass morphism como base de todos os nodes. Cada node usa `NodeCard` como wrapper visual e mantém sua lógica interna. Tailwind `dark:` variants (já configurado com `darkMode: ['class']`) controlam a adaptação automática ao tema. O `AiAgentNode` permanece dark-first por design mas com accent consistente.

**Tech Stack:** React + TypeScript, @xyflow/react, @phosphor-icons/react, Tailwind CSS (darkMode class já ativo em tailwind.config.ts)

---

## Mapa de Arquivos

| Ação | Arquivo |
|------|---------|
| **Criar** | `src/components/features/flow-editor/nodes/NodeCard.tsx` |
| **Modificar** | `src/components/features/flow-editor/nodes/TriggerNode.tsx` |
| **Modificar** | `src/components/features/flow-editor/nodes/ActionNode.tsx` |
| **Modificar** | `src/components/features/flow-editor/nodes/IfNode.tsx` |
| **Modificar** | `src/components/features/flow-editor/nodes/SwitchNode.tsx` |
| **Modificar** | `src/components/features/flow-editor/nodes/DelayNode.tsx` |
| **Modificar** | `src/components/features/flow-editor/nodes/AiAgentNode.tsx` |
| **Modificar** | `src/components/features/flow-editor/nodes/LlmModelNode.tsx` |

---

### Task 1: NodeCard — base glass morphism compartilhado

**Files:**
- Create: `src/components/features/flow-editor/nodes/NodeCard.tsx`

- [ ] **Step 1: Criar NodeCard.tsx**

```tsx
// src/components/features/flow-editor/nodes/NodeCard.tsx
import type { ReactNode, CSSProperties } from 'react'
import { nodeRunRing } from '../FlowRunContext'
import type { NodeRunStatus } from '../FlowRunContext'

type NodeCardProps = {
  accentColor: string
  selected?: boolean
  runStatus?: NodeRunStatus | null
  children: ReactNode
  minWidth?: number
  maxWidth?: number
  style?: CSSProperties
  className?: string
}

export function NodeCard({
  accentColor,
  selected,
  runStatus,
  children,
  minWidth = 180,
  maxWidth = 240,
  style,
  className,
}: NodeCardProps) {
  const ringClass = runStatus ? nodeRunRing(runStatus) : ''

  return (
    <div
      className={`
        relative rounded-xl
        bg-white/92 dark:bg-slate-900/90
        border border-slate-200/70 dark:border-slate-700/60
        transition-all duration-150
        ${ringClass}
        ${className ?? ''}
      `}
      style={{
        minWidth,
        maxWidth,
        borderLeft: `3px solid ${accentColor}`,
        boxShadow: selected
          ? `0 0 0 2px ${accentColor}45, 0 8px 32px rgba(0,0,0,0.14), inset 0 1px 0 rgba(255,255,255,0.7)`
          : `0 2px 14px rgba(0,0,0,0.07), 0 1px 0 rgba(255,255,255,0.65)`,
        ...(selected ? { filter: `drop-shadow(0 0 8px ${accentColor}28)` } : {}),
        ...style,
      }}
    >
      {children}
    </div>
  )
}
```

- [ ] **Step 2: Verificar TypeScript**

```bash
npx tsc --noEmit
```

Expected: sem erros

- [ ] **Step 3: Commit**

```bash
git add src/components/features/flow-editor/nodes/NodeCard.tsx
git commit -m "feat(flow): NodeCard base — glass morphism dual-theme"
```

---

### Task 2: Redesign TriggerNode

**Files:**
- Modify: `src/components/features/flow-editor/nodes/TriggerNode.tsx`

- [ ] **Step 1: Substituir TriggerNode.tsx**

```tsx
// src/components/features/flow-editor/nodes/TriggerNode.tsx
import { Handle, Position, type NodeProps } from '@xyflow/react'
import {
  UserPlus, ArrowsLeftRight, Tag, ChatCircle, ClipboardText,
  UsersThree, MegaphoneSimple, ArrowBendUpLeft, Clock, Play,
} from '@phosphor-icons/react'
import type { TriggerNodeData } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'

const ACCENT = '#f59e0b'

const ICONS: Record<string, React.ElementType> = {
  trigger_lead_created: UserPlus,
  trigger_lead_status_changed: ArrowsLeftRight,
  trigger_tag_added: Tag,
  trigger_message_received: ChatCircle,
  trigger_form_submitted: ClipboardText,
  trigger_lead_in_group: UsersThree,
  trigger_campaign_sent: MegaphoneSimple,
  trigger_campaign_replied: ArrowBendUpLeft,
  trigger_scheduled: Clock,
  trigger_manual: Play,
}

const LABELS: Record<string, string> = {
  trigger_lead_created: 'Novo Lead',
  trigger_lead_status_changed: 'Status Mudou',
  trigger_tag_added: 'Tag Adicionada',
  trigger_message_received: 'Mensagem Recebida',
  trigger_form_submitted: 'Formulário Enviado',
  trigger_lead_in_group: 'Adicionado a Grupo',
  trigger_campaign_sent: 'Campanha Enviada',
  trigger_campaign_replied: 'Resposta de Campanha',
  trigger_scheduled: 'Agendado',
  trigger_manual: 'Manual',
}

function getConditionPreview(data: TriggerNodeData, type: string): string | null {
  if (type === 'trigger_lead_status_changed' && (data.from_status || data.to_status)) {
    const parts: string[] = []
    if (data.from_status) parts.push(`de "${data.from_status}"`)
    if (data.to_status) parts.push(`para "${data.to_status}"`)
    return parts.join(' ')
  }
  if (type === 'trigger_tag_added' && data.tag) return `tag: "${data.tag}"`
  if (type === 'trigger_form_submitted' && data.form_id)
    return `formulário: ${String(data.form_id).slice(0, 8)}…`
  if (type === 'trigger_lead_in_group' && data.group_id)
    return `grupo: ${String(data.group_id).slice(0, 8)}…`
  if (type === 'trigger_campaign_sent' && data.campaign_id)
    return `campanha: ${String(data.campaign_id).slice(0, 8)}…`
  if (type === 'trigger_campaign_replied' && data.campaign_id)
    return `campanha: ${String(data.campaign_id).slice(0, 8)}…`
  if (type === 'trigger_scheduled' && data.run_at) {
    const d = new Date(data.run_at as string)
    if (isNaN(d.getTime())) return null
    return `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
  }
  return null
}

export function TriggerNode({ id, data, type, selected }: NodeProps) {
  const nodeData = data as unknown as TriggerNodeData
  const Icon = ICONS[type as string] ?? Play
  const label = LABELS[type as string] ?? 'Gatilho'
  const preview = getConditionPreview(nodeData, type as string)
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

  return (
    <NodeCard accentColor={ACCENT} selected={selected} runStatus={runStatus}>
      <NodeRunOverlay nodeId={id} />

      {/* Header */}
      <div className="flex items-center gap-2.5 px-3 pt-3 pb-2.5">
        <div
          className="flex items-center justify-center w-8 h-8 rounded-lg shrink-0"
          style={{ background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.25)' }}
        >
          <Icon size={17} weight="bold" style={{ color: ACCENT }} />
        </div>
        <div className="flex-1 min-w-0">
          <p
            className="text-[9px] font-bold uppercase tracking-[0.12em] leading-none mb-0.5"
            style={{ color: ACCENT }}
          >
            Gatilho
          </p>
          <p className="text-[13px] font-semibold text-slate-800 dark:text-slate-100 truncate leading-tight">
            {label}
          </p>
        </div>
      </div>

      {/* Divider */}
      <div className="mx-3 h-px bg-slate-100 dark:bg-slate-700/50" />

      {/* Preview */}
      <div className="px-3 py-2">
        {preview ? (
          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate leading-relaxed">
            {preview}
          </p>
        ) : (
          <p className="text-[11px] text-slate-400 dark:text-slate-500 italic">
            Nenhuma condição
          </p>
        )}
      </div>

      <Handle
        type="source"
        position={Position.Bottom}
        className="!w-3 !h-3 !border-2 !border-white dark:!border-slate-900 !shadow"
        style={{ background: ACCENT }}
      />
    </NodeCard>
  )
}
```

- [ ] **Step 2: Verificar TypeScript**

```bash
npx tsc --noEmit
```

Expected: sem erros

- [ ] **Step 3: Commit**

```bash
git add src/components/features/flow-editor/nodes/TriggerNode.tsx
git commit -m "feat(flow): TriggerNode glass morphism redesign"
```

---

### Task 3: Redesign ActionNode

**Files:**
- Modify: `src/components/features/flow-editor/nodes/ActionNode.tsx`

- [ ] **Step 1: Substituir ActionNode.tsx**

```tsx
// src/components/features/flow-editor/nodes/ActionNode.tsx
import { Handle, Position, type NodeProps } from '@xyflow/react'
import {
  User, Tag, UsersThree, MegaphoneSimple, WhatsappLogo,
  Envelope, Globe, ArrowsClockwise, Star, Trash, Plus,
  PencilSimple, ChatText, Gauge, Lightning, Robot,
} from '@phosphor-icons/react'
import type { ActionNodeData, ActionResource } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'

const RESOURCE_ICONS: Record<ActionResource, React.ElementType> = {
  lead: User,
  tag: Tag,
  group: UsersThree,
  campaign: MegaphoneSimple,
  whatsapp: WhatsappLogo,
  email: Envelope,
  http: Globe,
  ai_agent: Robot,
}

const RESOURCE_LABELS: Record<ActionResource, string> = {
  lead: 'Lead',
  tag: 'Tag',
  group: 'Grupo',
  campaign: 'Campanha',
  whatsapp: 'WhatsApp',
  email: 'Email',
  http: 'HTTP',
  ai_agent: 'Agente de IA',
}

const RESOURCE_ACCENT: Record<ActionResource, string> = {
  lead:     '#3b82f6',
  tag:      '#3b82f6',
  group:    '#3b82f6',
  campaign: '#8b5cf6',
  whatsapp: '#22c55e',
  email:    '#0ea5e9',
  http:     '#06b6d4',
  ai_agent: '#8b5cf6',
}

function getOperationLabel(resource: ActionResource, operation: string): string {
  const map: Record<string, Record<string, string>> = {
    lead: {
      update_field: 'Atualizar Campo',
      change_status: 'Mudar Status',
      update_score: 'Atualizar Score',
      add_note: 'Adicionar Nota',
      favorite: 'Favoritar',
      unfavorite: 'Desfavoritar',
      add_tag: 'Adicionar Tag',
      remove_tag: 'Remover Tag',
      assign_to_group: 'Adicionar a Grupo',
      remove_from_group: 'Remover de Grupo',
      qualify_ai: 'Qualificar com IA',
    },
    tag:      { create: 'Criar Tag', delete: 'Excluir Tag', add_to_lead: 'Adicionar ao Lead', remove_from_lead: 'Remover do Lead' },
    group:    { add_lead: 'Adicionar Lead', remove_lead: 'Remover Lead', create: 'Criar Grupo' },
    campaign: { start_for_lead: 'Iniciar para Lead', pause: 'Pausar', resume: 'Retomar' },
    whatsapp: { send_message: 'Enviar Mensagem' },
    email:    { send_email: 'Enviar Email' },
    http:     { request: 'Requisição HTTP' },
    ai_agent: { chat: 'Conversar com Agente' },
  }
  return map[resource]?.[operation] ?? operation
}

function getOperationIcon(resource: ActionResource, operation: string): React.ElementType {
  const map: Record<string, Record<string, React.ElementType>> = {
    lead: {
      update_field: PencilSimple,
      change_status: ArrowsClockwise,
      update_score: Gauge,
      add_note: ChatText,
      favorite: Star,
      unfavorite: Star,
      add_tag: Plus,
      remove_tag: Trash,
      assign_to_group: UsersThree,
      remove_from_group: UsersThree,
      qualify_ai: Lightning,
    },
    tag:      { create: Plus, delete: Trash, add_to_lead: Plus, remove_from_lead: Trash },
    group:    { add_lead: Plus, remove_lead: Trash, create: Plus },
    campaign: { start_for_lead: MegaphoneSimple, pause: MegaphoneSimple, resume: MegaphoneSimple },
    whatsapp: { send_message: WhatsappLogo },
    email:    { send_email: Envelope },
    http:     { request: Globe },
    ai_agent: { chat: Robot },
  }
  return map[resource]?.[operation] ?? PencilSimple
}

function getPayloadPreview(data: ActionNodeData): string | null {
  const { resource, operation, payload } = data
  if (!payload) return null
  if (resource === 'lead' && operation === 'change_status' && payload.status)
    return `→ ${payload.status}`
  if (resource === 'lead' && (operation === 'add_tag' || operation === 'remove_tag') && payload.tag)
    return `"${payload.tag}"`
  if (resource === 'lead' && operation === 'add_note' && payload.note) {
    const note = String(payload.note)
    return note.length > 34 ? note.slice(0, 34) + '…' : note
  }
  if (resource === 'whatsapp' && payload.message) {
    const msg = String(payload.message)
    return msg.length > 34 ? msg.slice(0, 34) + '…' : msg
  }
  if (resource === 'http' && payload.url) {
    const url = String(payload.url)
    const auth = payload.auth_mode && payload.auth_mode !== 'none' ? '🔐 ' : ''
    return `${auth}${payload.method ?? 'POST'} ${url.length > 20 ? url.slice(0, 20) + '…' : url}`
  }
  if (resource === 'lead' && operation === 'update_score' && payload.operation != null && payload.value != null) {
    const op = payload.operation === 'set' ? '=' : payload.operation === 'increment' ? '+' : '-'
    return `score ${op} ${payload.value}`
  }
  if (resource === 'lead' && operation === 'update_field' && payload.field) {
    const val = payload.value != null ? ` = ${payload.value}` : ''
    return `${payload.field}${val}`
  }
  if (resource === 'lead' && (operation === 'assign_to_group' || operation === 'remove_from_group') && payload.group_id)
    return `grupo: ${String(payload.group_id).slice(0, 8)}…`
  if (resource === 'email' && operation === 'send_email' && payload.subject) {
    const subj = String(payload.subject)
    return subj.length > 34 ? subj.slice(0, 34) + '…' : subj
  }
  if (resource === 'campaign' && payload.campaign_id)
    return `campanha: ${String(payload.campaign_id).slice(0, 8)}…`
  return null
}

export function ActionNode({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as ActionNodeData
  const resource = (nodeData.resource ?? 'lead') as ActionResource
  const operation = nodeData.operation ?? 'update_field'
  const accent = RESOURCE_ACCENT[resource] ?? '#3b82f6'
  const Icon = RESOURCE_ICONS[resource] ?? User
  const OpIcon = getOperationIcon(resource, operation)
  const opLabel = getOperationLabel(resource, operation)
  const preview = getPayloadPreview(nodeData)
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

  return (
    <NodeCard accentColor={accent} selected={selected} runStatus={runStatus}>
      <NodeRunOverlay nodeId={id} />

      <Handle
        type="target"
        position={Position.Top}
        className="!w-3 !h-3 !border-2 !border-white dark:!border-slate-900 !shadow"
        style={{ background: accent }}
      />

      {/* Header */}
      <div className="flex items-center gap-2.5 px-3 pt-3 pb-1.5">
        <div
          className="flex items-center justify-center w-8 h-8 rounded-lg shrink-0"
          style={{ background: `${accent}14`, border: `1px solid ${accent}28` }}
        >
          <Icon size={17} weight="bold" style={{ color: accent }} />
        </div>
        <div className="flex-1 min-w-0">
          <p
            className="text-[9px] font-bold uppercase tracking-[0.12em] leading-none mb-0.5"
            style={{ color: accent }}
          >
            {RESOURCE_LABELS[resource] ?? resource}
          </p>
          <div className="flex items-center gap-1 min-w-0">
            <OpIcon size={12} style={{ color: accent }} className="shrink-0 opacity-70" />
            <p className="text-[13px] font-semibold text-slate-800 dark:text-slate-100 truncate leading-tight">
              {opLabel}
            </p>
          </div>
        </div>
      </div>

      {/* Divider */}
      <div className="mx-3 h-px bg-slate-100 dark:bg-slate-700/50" />

      {/* Preview payload */}
      <div className="px-3 py-2">
        {preview ? (
          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate leading-relaxed font-mono">
            {preview}
          </p>
        ) : (
          <p className="text-[11px] text-slate-400 dark:text-slate-500 italic">
            Sem configuração
          </p>
        )}
      </div>

      <Handle
        type="source"
        position={Position.Bottom}
        className="!w-3 !h-3 !border-2 !border-white dark:!border-slate-900 !shadow"
        style={{ background: accent }}
      />
    </NodeCard>
  )
}
```

- [ ] **Step 2: Verificar TypeScript**

```bash
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
git add src/components/features/flow-editor/nodes/ActionNode.tsx
git commit -m "feat(flow): ActionNode glass morphism — accent por resource, preview mono"
```

---

### Task 4: Redesign IfNode

**Files:**
- Modify: `src/components/features/flow-editor/nodes/IfNode.tsx`

- [ ] **Step 1: Substituir IfNode.tsx**

```tsx
// src/components/features/flow-editor/nodes/IfNode.tsx
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { GitBranch } from '@phosphor-icons/react'
import type { IfNodeData, IfOperator } from '../types'
import { IF_OPERATORS } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'

const ACCENT = '#7c3aed'

function operatorLabel(op: IfOperator): string {
  return IF_OPERATORS.find(o => o.value === op)?.label ?? op
}

export function IfNode({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as IfNodeData
  const field = nodeData.field ?? ''
  const operator = nodeData.operator ?? 'eq'
  const value = nodeData.value ?? ''
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

  const needsValue = !['is_empty', 'is_not_empty'].includes(operator)
  const hasCondition = Boolean(field) && (!needsValue || value !== '')
  const conditionText = hasCondition
    ? `${field} ${operatorLabel(operator)}${needsValue && value !== '' ? ` ${typeof value === 'boolean' ? (value ? 'verdadeiro' : 'falso') : value}` : ''}`
    : null

  return (
    <NodeCard accentColor={ACCENT} selected={selected} runStatus={runStatus}>
      <NodeRunOverlay nodeId={id} />

      <Handle
        type="target"
        position={Position.Top}
        className="!w-3 !h-3 !border-2 !border-white dark:!border-slate-900 !shadow"
        style={{ background: ACCENT }}
      />

      {/* Header */}
      <div className="flex items-center gap-2.5 px-3 pt-3 pb-2.5">
        <div
          className="flex items-center justify-center w-8 h-8 rounded-lg shrink-0"
          style={{ background: 'rgba(124,58,237,0.12)', border: '1px solid rgba(124,58,237,0.25)' }}
        >
          <GitBranch size={17} weight="bold" style={{ color: ACCENT }} />
        </div>
        <div>
          <p
            className="text-[9px] font-bold uppercase tracking-[0.12em] leading-none mb-0.5"
            style={{ color: ACCENT }}
          >
            Lógica
          </p>
          <p className="text-[13px] font-semibold text-slate-800 dark:text-slate-100 leading-tight">
            IF / Condição
          </p>
        </div>
      </div>

      {/* Divider */}
      <div className="mx-3 h-px bg-slate-100 dark:bg-slate-700/50" />

      {/* Condição em monospace */}
      <div className="px-3 py-2">
        {conditionText ? (
          <p className="text-[11px] font-mono text-slate-600 dark:text-slate-300 truncate leading-relaxed">
            {conditionText}
          </p>
        ) : (
          <p className="text-[11px] text-slate-400 dark:text-slate-500 italic">
            Sem condição
          </p>
        )}
      </div>

      {/* Saídas Sim / Não */}
      <div className="flex items-center justify-between px-3 pb-2.5">
        <div className="flex items-center gap-1">
          <div className="w-2 h-2 rounded-full bg-emerald-400" />
          <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">Sim</span>
        </div>
        <div className="flex items-center gap-1">
          <span className="text-[10px] font-semibold text-red-500 dark:text-red-400">Não</span>
          <div className="w-2 h-2 rounded-full bg-red-400" />
        </div>
      </div>

      <Handle
        type="source"
        position={Position.Bottom}
        id="yes"
        style={{ left: '30%', background: '#10b981' }}
        className="!w-3 !h-3 !border-2 !border-white dark:!border-slate-900 !shadow"
      />
      <Handle
        type="source"
        position={Position.Bottom}
        id="no"
        style={{ left: '70%', background: '#ef4444' }}
        className="!w-3 !h-3 !border-2 !border-white dark:!border-slate-900 !shadow"
      />
    </NodeCard>
  )
}
```

- [ ] **Step 2: Verificar TypeScript**

```bash
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
git add src/components/features/flow-editor/nodes/IfNode.tsx
git commit -m "feat(flow): IfNode glass morphism — condição mono, indicadores Sim/Não"
```

---

### Task 5: Redesign SwitchNode

**Files:**
- Modify: `src/components/features/flow-editor/nodes/SwitchNode.tsx`

- [ ] **Step 1: Substituir SwitchNode.tsx**

```tsx
// src/components/features/flow-editor/nodes/SwitchNode.tsx
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { ArrowsSplit } from '@phosphor-icons/react'
import type { SwitchNodeData } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'

const ACCENT = '#7c3aed'

export function SwitchNode({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as SwitchNodeData
  const field = nodeData.field ?? ''
  const cases = nodeData.cases ?? []
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

  const visibleCases = cases.slice(0, 4)
  const totalHandles = visibleCases.length + 1

  return (
    <NodeCard accentColor={ACCENT} selected={selected} runStatus={runStatus} minWidth={200} maxWidth={260}>
      <NodeRunOverlay nodeId={id} />

      <Handle
        type="target"
        position={Position.Top}
        className="!w-3 !h-3 !border-2 !border-white dark:!border-slate-900 !shadow"
        style={{ background: ACCENT }}
      />

      {/* Header */}
      <div className="flex items-center gap-2.5 px-3 pt-3 pb-2.5">
        <div
          className="flex items-center justify-center w-8 h-8 rounded-lg shrink-0"
          style={{ background: 'rgba(124,58,237,0.12)', border: '1px solid rgba(124,58,237,0.25)' }}
        >
          <ArrowsSplit size={17} weight="bold" style={{ color: ACCENT }} />
        </div>
        <div className="flex-1 min-w-0">
          <p
            className="text-[9px] font-bold uppercase tracking-[0.12em] leading-none mb-0.5"
            style={{ color: ACCENT }}
          >
            Lógica
          </p>
          <p className="text-[13px] font-semibold text-slate-800 dark:text-slate-100 leading-tight">
            Switch
          </p>
        </div>
      </div>

      {/* Divider */}
      <div className="mx-3 h-px bg-slate-100 dark:bg-slate-700/50" />

      {/* Campo */}
      {field && (
        <div className="px-3 pt-2 pb-0">
          <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
            campo: <span className="font-semibold text-slate-700 dark:text-slate-200">{field}</span>
          </p>
        </div>
      )}

      {/* Cases como pills */}
      <div className="px-3 py-2 flex flex-wrap gap-1">
        {visibleCases.map((c, i) => (
          <span
            key={`${c.value}_${i}`}
            className="inline-flex items-center text-[10px] font-medium rounded-md px-1.5 py-0.5 max-w-[92px] truncate"
            style={{
              background: 'rgba(124,58,237,0.08)',
              border: '1px solid rgba(124,58,237,0.18)',
              color: ACCENT,
            }}
          >
            {c.label || c.value}
          </span>
        ))}
        {cases.length > 4 && (
          <span className="text-[10px] text-slate-400 dark:text-slate-500 self-center">
            +{cases.length - 4}…
          </span>
        )}
        <span
          className="inline-flex items-center text-[10px] font-medium rounded-md px-1.5 py-0.5"
          style={{
            background: 'rgba(100,116,139,0.08)',
            border: '1px solid rgba(100,116,139,0.18)',
            color: '#64748b',
          }}
        >
          default
        </span>
      </div>

      {/* Handles de saída */}
      {[...visibleCases, { id: undefined, value: 'default', label: 'default' }].map((c, i) => {
        const handleId = i < visibleCases.length ? (c.id ?? `case_${i}`) : 'default'
        return (
          <Handle
            key={handleId}
            type="source"
            position={Position.Bottom}
            id={handleId}
            style={{
              left: `${((i + 1) / (totalHandles + 1)) * 100}%`,
              background: i < visibleCases.length ? ACCENT : '#64748b',
            }}
            className="!w-3 !h-3 !border-2 !border-white dark:!border-slate-900 !shadow"
          />
        )
      })}
    </NodeCard>
  )
}
```

- [ ] **Step 2: Verificar TypeScript**

```bash
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
git add src/components/features/flow-editor/nodes/SwitchNode.tsx
git commit -m "feat(flow): SwitchNode glass morphism — cases como pills"
```

---

### Task 6: Redesign DelayNode

**Files:**
- Modify: `src/components/features/flow-editor/nodes/DelayNode.tsx`

- [ ] **Step 1: Substituir DelayNode.tsx**

```tsx
// src/components/features/flow-editor/nodes/DelayNode.tsx
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Timer } from '@phosphor-icons/react'
import type { DelayNodeData } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'

const ACCENT = '#64748b'

const UNIT_DISPLAY: Record<string, { singular: string; plural: string }> = {
  min:  { singular: 'minuto',  plural: 'minutos'  },
  hour: { singular: 'hora',    plural: 'horas'    },
  day:  { singular: 'dia',     plural: 'dias'     },
}

export function DelayNode({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as DelayNodeData
  const rawAmount = nodeData.amount ?? 1
  const amount = typeof rawAmount === 'number' && !isNaN(rawAmount) && rawAmount > 0
    ? Math.floor(rawAmount)
    : 1
  const rawUnit = nodeData.unit ?? 'hour'
  const unit: keyof typeof UNIT_DISPLAY = rawUnit in UNIT_DISPLAY ? rawUnit as keyof typeof UNIT_DISPLAY : 'hour'
  const unitInfo = UNIT_DISPLAY[unit]
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

  return (
    <NodeCard accentColor={ACCENT} selected={selected} runStatus={runStatus} minWidth={160} maxWidth={220}>
      <NodeRunOverlay nodeId={id} />

      <Handle
        type="target"
        position={Position.Top}
        className="!w-3 !h-3 !border-2 !border-white dark:!border-slate-900 !shadow"
        style={{ background: ACCENT }}
      />

      {/* Header */}
      <div className="flex items-center gap-2.5 px-3 pt-3 pb-2.5">
        <div
          className="flex items-center justify-center w-8 h-8 rounded-lg shrink-0"
          style={{ background: 'rgba(100,116,139,0.10)', border: '1px solid rgba(100,116,139,0.20)' }}
        >
          <Timer size={17} weight="bold" style={{ color: ACCENT }} />
        </div>
        <div>
          <p
            className="text-[9px] font-bold uppercase tracking-[0.12em] leading-none mb-0.5"
            style={{ color: ACCENT }}
          >
            Aguardar
          </p>
          <p className="text-[13px] font-semibold text-slate-800 dark:text-slate-100 leading-tight">
            Delay
          </p>
        </div>
      </div>

      {/* Divider */}
      <div className="mx-3 h-px bg-slate-100 dark:bg-slate-700/50" />

      {/* Tempo em destaque */}
      <div className="px-3 py-3 flex items-baseline gap-1.5">
        <span className="text-2xl font-bold text-slate-700 dark:text-slate-200 leading-none tabular-nums">
          {amount}
        </span>
        <span className="text-[12px] font-medium text-slate-500 dark:text-slate-400 leading-none">
          {amount === 1 ? unitInfo.singular : unitInfo.plural}
        </span>
      </div>

      <Handle
        type="source"
        position={Position.Bottom}
        className="!w-3 !h-3 !border-2 !border-white dark:!border-slate-900 !shadow"
        style={{ background: ACCENT }}
      />
    </NodeCard>
  )
}
```

- [ ] **Step 2: Verificar TypeScript**

```bash
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
git add src/components/features/flow-editor/nodes/DelayNode.tsx
git commit -m "feat(flow): DelayNode — tempo em tipografia grande"
```

---

### Task 7: Redesign AiAgentNode — preview do prompt + ícones de porto

**Files:**
- Modify: `src/components/features/flow-editor/nodes/AiAgentNode.tsx`

- [ ] **Step 1: Substituir AiAgentNode.tsx**

```tsx
// src/components/features/flow-editor/nodes/AiAgentNode.tsx
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Robot, Brain, Wrench } from '@phosphor-icons/react'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import { useFlowEditorCtx } from '../FlowEditorContext'
import type { PortType } from '../FlowEditorContext'
import type { AiAgentPayload } from '../types'

const ACCENT = '#8b5cf6'

type AiAgentData = { payload?: AiAgentPayload }

const PORT_CONFIG: Array<{
  id: PortType
  label: string
  required: boolean
  color: string
  Icon: React.ElementType
}> = [
  { id: 'model',  label: 'Modelo',      required: true,  color: '#60a5fa', Icon: Robot  },
  { id: 'memory', label: 'Memória',      required: false, color: '#34d399', Icon: Brain  },
  { id: 'tools',  label: 'Ferramentas',  required: false, color: '#fbbf24', Icon: Wrench },
]

export function AiAgentNode({ id, data, selected }: NodeProps) {
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]
  const { onPortClick } = useFlowEditorCtx()
  const nodeData = data as unknown as AiAgentData
  const payload = nodeData.payload ?? {}

  const promptPreview = payload.system_prompt
    ? payload.system_prompt.slice(0, 48) + (payload.system_prompt.length > 48 ? '…' : '')
    : null

  return (
    <div className="relative w-[230px]">
      <NodeRunOverlay nodeId={id} />

      <Handle
        type="target"
        position={Position.Top}
        id="input"
        style={{ background: '#64748b' }}
        className="!w-3 !h-3 !border-2 !border-slate-800 !shadow"
      />

      <div
        className={`
          rounded-xl overflow-hidden
          bg-[#16213e] dark:bg-[#0f172a]
          transition-all duration-150
          ${runStatus
            ? nodeRunRing(runStatus)
            : selected
              ? 'shadow-[0_0_20px_rgba(139,92,246,0.35)]'
              : 'shadow-[0_4px_20px_rgba(0,0,0,0.5)] hover:shadow-[0_6px_28px_rgba(0,0,0,0.6)]'
          }
        `}
        style={{
          border: selected
            ? '1px solid rgba(139,92,246,0.6)'
            : '1px solid rgba(139,92,246,0.2)',
          borderLeft: `3px solid ${ACCENT}`,
        }}
      >
        {/* Header */}
        <div className="flex items-center gap-2.5 px-3 py-2.5 border-b border-slate-700/50">
          <div
            className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
            style={{ background: 'rgba(139,92,246,0.20)', border: '1px solid rgba(139,92,246,0.35)' }}
          >
            <Robot size={17} weight="bold" style={{ color: ACCENT }} />
          </div>
          <div className="min-w-0 flex-1">
            <p
              className="text-[9px] font-bold uppercase tracking-[0.12em] leading-none mb-0.5"
              style={{ color: ACCENT }}
            >
              Agente IA
            </p>
            <p className="text-[13px] font-semibold text-white leading-tight truncate">
              Agente de IA
            </p>
          </div>
        </div>

        {/* Prompt preview */}
        <div className="px-3 py-2 border-b border-slate-700/30">
          {promptPreview ? (
            <p className="text-[10px] text-slate-400 leading-relaxed line-clamp-2">
              {promptPreview}
            </p>
          ) : (
            <p className="text-[10px] text-slate-600 italic">
              Sem prompt configurado
            </p>
          )}
        </div>

        {/* Port buttons */}
        <div className="grid grid-cols-3 px-2 pt-2.5 pb-5">
          {PORT_CONFIG.map((port) => (
            <div key={port.id} className="flex flex-col items-center gap-1.5">
              <port.Icon size={11} style={{ color: port.color }} />
              <p
                className="text-[8px] font-medium text-center leading-tight"
                style={{ color: port.color }}
              >
                {port.label}{port.required && <span className="text-red-400">*</span>}
              </p>
              <button
                className="nodrag nopan w-5 h-5 rounded-full flex items-center justify-center text-white font-bold transition-all hover:scale-110 active:scale-95"
                style={{
                  background: `${port.color}18`,
                  border: `1.5px solid ${port.color}55`,
                  fontSize: '14px',
                  lineHeight: 1,
                }}
                onClick={(e) => { e.stopPropagation(); onPortClick(id, port.id) }}
                title={`Adicionar ${port.label}`}
              >
                +
              </button>
            </div>
          ))}
        </div>
      </div>

      <Handle type="target" position={Position.Bottom} id="model"
        style={{ left: '16.5%', background: '#60a5fa' }}
        className="!w-3 !h-3 !border-2 !border-slate-800 !shadow" />
      <Handle type="target" position={Position.Bottom} id="memory"
        style={{ left: '50%', background: '#34d399' }}
        className="!w-3 !h-3 !border-2 !border-slate-800 !shadow" />
      <Handle type="target" position={Position.Bottom} id="tools"
        style={{ left: '83.5%', background: '#fbbf24' }}
        className="!w-3 !h-3 !border-2 !border-slate-800 !shadow" />

      <Handle type="source" position={Position.Right} id="output"
        style={{ background: '#64748b' }}
        className="!w-3 !h-3 !border-2 !border-slate-800 !shadow" />
    </div>
  )
}
```

- [ ] **Step 2: Verificar TypeScript**

```bash
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
git add src/components/features/flow-editor/nodes/AiAgentNode.tsx
git commit -m "feat(flow): AiAgentNode — preview do prompt, ícones de porto, border-left accent"
```

---

### Task 8: Polir LlmModelNode — label do provider e modelo

**Files:**
- Modify: `src/components/features/flow-editor/nodes/LlmModelNode.tsx`

- [ ] **Step 1: Substituir LlmModelNode.tsx**

```tsx
// src/components/features/flow-editor/nodes/LlmModelNode.tsx
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Robot } from '@phosphor-icons/react'
import { getProvider } from '../ai-providers'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import { ProviderIcon } from '../ProviderIcon'
import type { LlmModelPayload } from '../types'

type LlmModelData = {
  label?: string
  payload?: LlmModelPayload
}

const PROVIDER_BG: Record<string, string> = {
  anthropic:  '#1c0d04',
  openai:     '#051f17',
  gemini:     '#070f1f',
  groq:       '#180500',
  openrouter: '#0d0621',
  deepseek:   '#061228',
  grok:       '#0d0d0d',
}

const PROVIDER_RING: Record<string, string> = {
  anthropic:  '#d4520f',
  openai:     '#16a34a',
  gemini:     '#3b82f6',
  groq:       '#ef4444',
  openrouter: '#7c3aed',
  deepseek:   '#3b82f6',
  grok:       '#4b5563',
}

const PROVIDER_LABEL: Record<string, string> = {
  anthropic:  'Anthropic',
  openai:     'OpenAI',
  gemini:     'Google',
  groq:       'Groq',
  openrouter: 'OpenRouter',
  deepseek:   'DeepSeek',
  grok:       'xAI Grok',
}

const NODE_SIZE = 72

function truncateModel(model: string): string {
  return model.length <= 16 ? model : model.slice(0, 14) + '…'
}

export function LlmModelNode({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as LlmModelData
  const payload = nodeData.payload ?? {}
  const providerKey = payload.provider ?? ''
  getProvider(providerKey)

  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

  const bg          = PROVIDER_BG[providerKey]    ?? '#111827'
  const ring        = PROVIDER_RING[providerKey]  ?? '#4b5563'
  const providerLabel = PROVIDER_LABEL[providerKey] ?? providerKey
  const modelId     = payload.custom_model || payload.model_id || ''

  const borderColor = selected ? '#60a5fa' : ring
  const boxShadow = selected
    ? `0 0 0 3px #60a5fa28, 0 8px 28px rgba(0,0,0,.6)`
    : `0 0 20px ${ring}60, 0 6px 24px rgba(0,0,0,.55), inset 0 1px 0 #ffffff0a`

  return (
    <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
      <Handle
        type="source"
        position={Position.Top}
        id="model-out"
        style={{
          top: -5,
          width: 10,
          height: 10,
          background: '#3b82f6',
          border: '2px solid #1e293b',
          boxShadow: '0 1px 4px rgba(0,0,0,.5)',
        }}
      />

      <div
        className={`
          rounded-full flex items-center justify-center
          transition-all duration-200 cursor-default
          ${runStatus
            ? nodeRunRing(runStatus)
            : selected
              ? 'ring-2 ring-blue-400 ring-offset-2 ring-offset-[#0d1117]'
              : 'hover:scale-[1.05] hover:brightness-110'
          }
        `}
        style={{
          width:  NODE_SIZE,
          height: NODE_SIZE,
          background: `radial-gradient(ellipse at 38% 30%, rgba(255,255,255,.07) 0%, rgba(0,0,0,0) 65%), ${bg}`,
          border: `2px solid ${borderColor}`,
          boxShadow,
        }}
      >
        {providerKey
          ? <ProviderIcon provider={providerKey} size={32} />
          : <Robot size={26} weight="bold" color="#64748b" />
        }
      </div>

      {/* Provider + model label abaixo do círculo */}
      <div style={{ textAlign: 'center', pointerEvents: 'none' }}>
        {providerLabel && (
          <p style={{
            fontSize: 9,
            fontWeight: 700,
            color: ring,
            letterSpacing: '0.08em',
            lineHeight: 1.3,
            textTransform: 'uppercase',
          }}>
            {providerLabel}
          </p>
        )}
        {modelId && (
          <p style={{
            fontSize: 9,
            color: '#94a3b8',
            lineHeight: 1.2,
            fontFamily: 'monospace',
            marginTop: 1,
          }}>
            {truncateModel(modelId)}
          </p>
        )}
      </div>
    </div>
  )
}
```

- [ ] **Step 2: Verificar TypeScript**

```bash
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
git add src/components/features/flow-editor/nodes/LlmModelNode.tsx
git commit -m "feat(flow): LlmModelNode — label do provider e modelo abaixo do círculo"
```

---

### Task 9: Build final e verificação

**Files:**
- Nenhuma modificação de arquivo

- [ ] **Step 1: TypeScript check completo**

```bash
npx tsc --noEmit
```

Expected: 0 erros

- [ ] **Step 2: Build de produção**

```bash
npm run build
```

Expected: build bem-sucedido, 0 erros

- [ ] **Step 3: Verificar cada tipo de node visualmente**

Abrir `http://localhost:5173` → Automações → Fluxos PLUS → abrir qualquer fluxo.

Arrastar um de cada tipo para o canvas e conferir:
- **TriggerNode**: borda esquerda âmbar, header + divider + preview abaixo
- **ActionNode**: borda na cor do resource (azul/verde/violeta), preview em monospace
- **IfNode**: condição em fonte mono, pontos coloridos Sim/Não
- **SwitchNode**: cases como pills compactos
- **DelayNode**: número grande `2` + `horas` ao lado
- **AiAgentNode**: preview do prompt visível em dark card
- **LlmModelNode**: label do provider + model id abaixo do círculo

- [ ] **Step 4: Commit final**

```bash
git add -A
git commit -m "feat(flow): node redesign completo — glass morphism dual-theme, NodeCard compartilhado"
```
