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
