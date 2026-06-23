import { Handle, Position, type NodeProps } from '@xyflow/react'
import {
  User, Tag, UsersThree, MegaphoneSimple, WhatsappLogo,
  Envelope, Globe, ArrowsClockwise, Star, Trash, Plus,
  PencilSimple, ChatText, Gauge, Lightning, Robot,
} from '@phosphor-icons/react'
import type { ActionNodeData, ActionResource } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'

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

const RESOURCE_COLORS: Record<ActionResource, { text: string; bg: string; border: string; iconBg: string; iconText: string }> = {
  lead: { text: 'text-blue-900', bg: 'bg-blue-50', border: 'border-blue-300', iconBg: 'bg-blue-200', iconText: 'text-blue-700' },
  tag: { text: 'text-blue-900', bg: 'bg-blue-50', border: 'border-blue-300', iconBg: 'bg-blue-200', iconText: 'text-blue-700' },
  group: { text: 'text-blue-900', bg: 'bg-blue-50', border: 'border-blue-300', iconBg: 'bg-blue-200', iconText: 'text-blue-700' },
  campaign: { text: 'text-blue-900', bg: 'bg-blue-50', border: 'border-blue-300', iconBg: 'bg-blue-200', iconText: 'text-blue-700' },
  whatsapp: { text: 'text-green-900', bg: 'bg-green-50', border: 'border-green-300', iconBg: 'bg-green-200', iconText: 'text-green-700' },
  email: { text: 'text-blue-900', bg: 'bg-blue-50', border: 'border-blue-300', iconBg: 'bg-blue-200', iconText: 'text-blue-700' },
  http: { text: 'text-cyan-900', bg: 'bg-cyan-50', border: 'border-cyan-300', iconBg: 'bg-cyan-200', iconText: 'text-cyan-700' },
  ai_agent: { text: 'text-violet-900', bg: 'bg-violet-50', border: 'border-violet-300', iconBg: 'bg-violet-200', iconText: 'text-violet-700' },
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
    tag: {
      create: 'Criar Tag',
      delete: 'Excluir Tag',
      add_to_lead: 'Adicionar ao Lead',
      remove_from_lead: 'Remover do Lead',
    },
    group: {
      add_lead: 'Adicionar Lead',
      remove_lead: 'Remover Lead',
      create: 'Criar Grupo',
    },
    campaign: {
      start_for_lead: 'Iniciar para Lead',
      pause: 'Pausar',
      resume: 'Retomar',
    },
    whatsapp: { send_message: 'Enviar Mensagem' },
    email: { send_email: 'Enviar Email' },
    http: { request: 'Requisição HTTP' },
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
    tag: { create: Plus, delete: Trash, add_to_lead: Plus, remove_from_lead: Trash },
    group: { add_lead: Plus, remove_lead: Trash, create: Plus },
    campaign: { start_for_lead: MegaphoneSimple, pause: MegaphoneSimple, resume: MegaphoneSimple },
    whatsapp: { send_message: WhatsappLogo },
    email: { send_email: Envelope },
    http: { request: Globe },
    ai_agent: { chat: Robot },
  }
  return map[resource]?.[operation] ?? PencilSimple
}

function getPayloadPreview(data: ActionNodeData): string | null {
  const { resource, operation, payload } = data
  if (!payload) return null
  if (resource === 'lead' && operation === 'change_status' && payload.status) {
    return `→ ${payload.status}`
  }
  if (resource === 'lead' && (operation === 'add_tag' || operation === 'remove_tag') && payload.tag) {
    return `"${payload.tag}"`
  }
  if ((resource === 'lead' && operation === 'add_note') && payload.note) {
    const note = String(payload.note)
    return note.length > 30 ? note.slice(0, 30) + '…' : note
  }
  if (resource === 'whatsapp' && payload.message) {
    const msg = String(payload.message)
    return msg.length > 30 ? msg.slice(0, 30) + '…' : msg
  }
  if (resource === 'http' && payload.url) {
    const url = String(payload.url)
    const auth = payload.auth_mode && payload.auth_mode !== 'none' ? ' 🔐' : ''
    return `${payload.method ?? 'POST'}${auth} ${url.length > 22 ? url.slice(0, 22) + '…' : url}`
  }
  if (resource === 'lead' && operation === 'update_score') {
    if (payload.operation == null || payload.value == null) return null
    const op = payload.operation === 'set' ? '=' : payload.operation === 'increment' ? '+' : '-'
    return `score ${op} ${payload.value}`
  }
  if (resource === 'lead' && operation === 'update_field' && payload.field) {
    const val = payload.value != null ? ` = ${payload.value}` : ''
    return `${payload.field}${val}`
  }
  if (resource === 'lead' && (operation === 'assign_to_group' || operation === 'remove_from_group') && payload.group_id) {
    return `grupo: ${String(payload.group_id).slice(0, 8)}…`
  }
  if (resource === 'email' && operation === 'send_email' && payload.subject) {
    const subj = String(payload.subject)
    return subj.length > 30 ? subj.slice(0, 30) + '…' : subj
  }
  if (resource === 'campaign' && payload.campaign_id) {
    return `campanha: ${String(payload.campaign_id).slice(0, 8)}…`
  }
  return null
}

export function ActionNode({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as ActionNodeData
  const resource = nodeData.resource ?? 'lead'
  const operation = nodeData.operation ?? 'update_field'
  const colors = RESOURCE_COLORS[resource as ActionResource] ?? RESOURCE_COLORS.lead
  const Icon = RESOURCE_ICONS[resource as ActionResource] ?? User
  const OpIcon = getOperationIcon(resource as ActionResource, operation)
  const opLabel = getOperationLabel(resource as ActionResource, operation)
  const preview = getPayloadPreview(nodeData)
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

  return (
    <div
      className={`
        relative min-w-[180px] max-w-[240px] rounded-xl border-2 shadow-md transition-shadow
        ${colors.bg} ${colors.border}
        ${runStatus ? nodeRunRing(runStatus) : selected ? 'ring-2 ring-offset-1 shadow-lg ring-blue-400' : 'hover:shadow-lg'}
      `}
    >
      <NodeRunOverlay nodeId={id} />

      {/* Handle de entrada (top) */}
      <Handle
        type="target"
        position={Position.Top}
        className="!w-3 !h-3 !bg-blue-400 !border-2 !border-white !shadow"
      />

      {/* Header: resource */}
      <div className="flex items-center gap-2 px-3 pt-3 pb-1">
        <div className={`flex items-center justify-center w-7 h-7 rounded-lg ${colors.iconBg}`}>
          <Icon size={15} weight="bold" className={colors.iconText} />
        </div>
        <p className={`text-[10px] font-semibold uppercase tracking-wide ${colors.iconText}`}>
          {RESOURCE_LABELS[resource as ActionResource] ?? resource}
        </p>
      </div>

      {/* Operation */}
      <div className="flex items-center gap-1.5 px-3 pb-2">
        <OpIcon size={13} className={colors.iconText} />
        <p className={`text-sm font-semibold truncate ${colors.text}`}>
          {opLabel}
        </p>
      </div>

      {/* Preview do payload */}
      {preview && (
        <div className="px-3 pb-3">
          <p className={`text-[11px] rounded-md px-2 py-1 truncate ${colors.iconText} ${colors.iconBg}`}>
            {preview}
          </p>
        </div>
      )}

      {!preview && <div className="pb-3" />}

      {/* Handle de saída (bottom) */}
      <Handle
        type="source"
        position={Position.Bottom}
        className="!w-3 !h-3 !bg-blue-400 !border-2 !border-white !shadow"
      />
    </div>
  )
}
