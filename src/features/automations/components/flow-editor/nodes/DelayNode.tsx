import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Timer } from '@phosphor-icons/react'
import type { DelayNodeData } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { NodeIssuesBadge } from './NodeIssuesBadge'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'
import { NODE_ACCENT } from '../theme'

const ACCENT = NODE_ACCENT.logic_delay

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
      <NodeIssuesBadge nodeId={id} />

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
