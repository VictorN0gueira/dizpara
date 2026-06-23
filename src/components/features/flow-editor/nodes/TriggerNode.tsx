import { Handle, Position, type NodeProps } from '@xyflow/react'
import {
  UserPlus, ArrowsLeftRight, Tag, ChatCircle, ClipboardText,
  UsersThree, MegaphoneSimple, ArrowBendUpLeft, Clock, Play,
} from '@phosphor-icons/react'
import type { TriggerNodeData } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'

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
    const parts = []
    if (data.from_status) parts.push(`de "${data.from_status}"`)
    if (data.to_status) parts.push(`para "${data.to_status}"`)
    return parts.join(' ')
  }
  if (type === 'trigger_tag_added' && data.tag) return `tag: "${data.tag}"`
  if (type === 'trigger_form_submitted' && data.form_id) return `formulário: ${String(data.form_id).slice(0, 8)}…`
  if (type === 'trigger_lead_in_group' && data.group_id) return `grupo: ${String(data.group_id).slice(0, 8)}…`
  if (type === 'trigger_campaign_sent' && data.campaign_id) return `campanha: ${String(data.campaign_id).slice(0, 8)}…`
  if (type === 'trigger_campaign_replied' && data.campaign_id) return `campanha: ${String(data.campaign_id).slice(0, 8)}…`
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
    <div
      className={`
        relative min-w-[180px] max-w-[240px] rounded-xl border-2 shadow-md transition-shadow
        bg-amber-50 border-amber-300
        ${runStatus ? nodeRunRing(runStatus) : selected ? 'ring-2 ring-amber-400 ring-offset-1 shadow-lg' : 'hover:shadow-lg'}
      `}
    >
      <NodeRunOverlay nodeId={id} />
      {/* Header */}
      <div className="flex items-center gap-2 px-3 pt-3 pb-2">
        <div className="flex items-center justify-center w-7 h-7 rounded-lg bg-amber-200">
          <Icon size={15} weight="bold" className="text-amber-700" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-[10px] font-semibold text-amber-600 uppercase tracking-wide leading-none mb-0.5">
            Gatilho
          </p>
          <p className="text-sm font-semibold text-amber-900 truncate leading-tight">
            {label}
          </p>
        </div>
      </div>

      {/* Preview de condição */}
      {preview && (
        <div className="px-3 pb-3">
          <p className="text-[11px] text-amber-700 bg-amber-100 rounded-md px-2 py-1 truncate">
            {preview}
          </p>
        </div>
      )}

      {!preview && <div className="pb-3" />}

      {/* Handle de saída (bottom) */}
      <Handle
        type="source"
        position={Position.Bottom}
        className="!w-3 !h-3 !bg-amber-400 !border-2 !border-white !shadow"
      />
    </div>
  )
}
