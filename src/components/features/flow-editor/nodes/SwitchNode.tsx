import { Handle, Position, type NodeProps } from '@xyflow/react'
import { ArrowsSplit } from '@phosphor-icons/react'
import type { SwitchNodeData } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'

export function SwitchNode({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as SwitchNodeData
  const field = nodeData.field ?? ''
  const cases = nodeData.cases ?? []
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

  // Total de handles: cada case + 1 default
  const totalHandles = cases.length + 1

  return (
    <div
      className={`
        relative min-w-[200px] max-w-[260px] rounded-xl border-2 shadow-md transition-shadow
        bg-violet-50 border-violet-300
        ${selected ? 'ring-2 ring-violet-400 ring-offset-1 shadow-lg' : runStatus ? nodeRunRing(runStatus) : 'hover:shadow-lg'}
      `}
    >
      <NodeRunOverlay nodeId={id} />

      {/* Handle de entrada (top) */}
      <Handle
        type="target"
        position={Position.Top}
        className="!w-3 !h-3 !bg-violet-400 !border-2 !border-white !shadow"
      />

      {/* Header */}
      <div className="flex items-center gap-2 px-3 pt-3 pb-2">
        <div className="flex items-center justify-center w-7 h-7 rounded-lg bg-violet-200">
          <ArrowsSplit size={15} weight="bold" className="text-violet-700" />
        </div>
        <div>
          <p className="text-[10px] font-semibold text-violet-600 uppercase tracking-wide leading-none mb-0.5">
            Lógica
          </p>
          <p className="text-sm font-semibold text-violet-900">
            Switch
          </p>
        </div>
      </div>

      {/* Campo */}
      {field && (
        <div className="px-3 pb-1">
          <p className="text-[11px] text-violet-600">
            Campo: <span className="font-semibold">{field}</span>
          </p>
        </div>
      )}

      {/* Cases */}
      <div className="px-3 pb-3 space-y-1">
        {cases.slice(0, 4).map((c, i) => (
          <div key={`case_${i}`} className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-violet-700 bg-violet-100 rounded px-2 py-0.5 truncate flex-1">
              {c.label || c.value}
            </span>
            <span className="text-[9px] text-violet-400 font-mono">
              /{i + 1}
            </span>
          </div>
        ))}
        {cases.length > 4 && (
          <p className="text-[10px] text-violet-400">
            +{cases.length - 4} mais…
          </p>
        )}
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span className="text-[10px] text-slate-500 bg-slate-100 rounded px-2 py-0.5 truncate flex-1">
            default
          </span>
          <span className="text-[9px] text-slate-400 font-mono">
            /d
          </span>
        </div>
      </div>

      {/* Handles de saída — um por case + default, espaçados uniformemente */}
      {[...cases, { value: 'default', label: 'default' }].map((_, i) => {
        const handleId = i < cases.length ? `case_${i}` : 'default'
        return (
        <Handle
          key={handleId}
          type="source"
          position={Position.Bottom}
          id={handleId}
          style={{
            left: `${((i + 1) / (totalHandles + 1)) * 100}%`,
          }}
          className="!w-3 !h-3 !bg-violet-400 !border-2 !border-white !shadow"
        />
        )
      })}
    </div>
  )
}
