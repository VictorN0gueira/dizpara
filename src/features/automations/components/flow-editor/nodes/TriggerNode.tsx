import { Handle, Position, type NodeProps } from '@xyflow/react'
import {
  UserPlus, ArrowsLeftRight, Tag, ChatCircle, ClipboardText,
  UsersThree, MegaphoneSimple, ArrowBendUpLeft, Clock, Play,
} from '@phosphor-icons/react'
import type { TriggerNodeData } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { NodeIssuesBadge } from './NodeIssuesBadge'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'
import { NODE_ACCENT } from '../theme'

const ACCENT = NODE_ACCENT.trigger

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
    <NodeCard accentColor={ACCENT} selected={selected} runStatus={runStatus} shape="trigger">
      <NodeRunOverlay nodeId={id} />
      <NodeIssuesBadge nodeId={id} />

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
