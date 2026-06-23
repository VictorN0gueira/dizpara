import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Timer } from '@phosphor-icons/react'
import type { DelayNodeData } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'

const UNIT_LABELS = { min: 'minuto(s)', hour: 'hora(s)', day: 'dia(s)' }

export function DelayNode({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as DelayNodeData
  const rawAmount = nodeData.amount ?? 1
  const amount = typeof rawAmount === 'number' && !isNaN(rawAmount) && rawAmount > 0
    ? Math.floor(rawAmount)
    : 1
  const rawUnit = nodeData.unit ?? 'hour'
  const unit = rawUnit in UNIT_LABELS ? rawUnit : 'hour'
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

  return (
    <div
      className={`
        relative min-w-[160px] max-w-[220px] rounded-xl border-2 shadow-md transition-shadow
        bg-slate-50 border-slate-300
        ${runStatus ? nodeRunRing(runStatus) : selected ? 'ring-2 ring-slate-400 ring-offset-1 shadow-lg' : 'hover:shadow-lg'}
      `}
    >
      <NodeRunOverlay nodeId={id} />

      {/* Handle de entrada (top) */}
      <Handle
        type="target"
        position={Position.Top}
        className="!w-3 !h-3 !bg-slate-400 !border-2 !border-white !shadow"
      />

      {/* Header */}
      <div className="flex items-center gap-2 px-3 pt-3 pb-2">
        <div className="flex items-center justify-center w-7 h-7 rounded-lg bg-slate-200">
          <Timer size={15} weight="bold" className="text-slate-600" />
        </div>
        <div>
          <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide leading-none mb-0.5">
            Lógica
          </p>
          <p className="text-sm font-semibold text-slate-700">
            Aguardar
          </p>
        </div>
      </div>

      {/* Preview */}
      <div className="px-3 pb-3">
        <p className="text-[12px] text-slate-600 bg-slate-100 rounded-md px-2 py-1 text-center font-medium">
          ⏱ {amount} {UNIT_LABELS[unit as keyof typeof UNIT_LABELS] ?? 'hora(s)'}
        </p>
      </div>

      {/* Handle de saída (bottom) */}
      <Handle
        type="source"
        position={Position.Bottom}
        className="!w-3 !h-3 !bg-slate-400 !border-2 !border-white !shadow"
      />
    </div>
  )
}
