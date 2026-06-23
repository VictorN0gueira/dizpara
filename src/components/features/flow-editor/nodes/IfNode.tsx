import { Handle, Position, type NodeProps } from '@xyflow/react'
import { GitBranch } from '@phosphor-icons/react'
import type { IfNodeData, IfOperator } from '../types'
import { IF_OPERATORS } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'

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
  const hasCondition = Boolean(field) && Boolean(operator) && (!needsValue || value !== '')

  return (
    <div
      className={`
        relative min-w-[180px] max-w-[240px] rounded-xl border-2 shadow-md transition-shadow
        bg-violet-50 border-violet-300
        ${runStatus ? nodeRunRing(runStatus) : selected ? 'ring-2 ring-violet-400 ring-offset-1 shadow-lg' : 'hover:shadow-lg'}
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
          <GitBranch size={15} weight="bold" className="text-violet-700" />
        </div>
        <div>
          <p className="text-[10px] font-semibold text-violet-600 uppercase tracking-wide leading-none mb-0.5">
            Lógica
          </p>
          <p className="text-sm font-semibold text-violet-900">
            IF / Condição
          </p>
        </div>
      </div>

      {/* Condição */}
      {hasCondition && (
        <div className="px-3 pb-2">
          <p className="text-[11px] text-violet-700 bg-violet-100 rounded-md px-2 py-1 text-center truncate">
            {field} {operatorLabel(operator)}{value !== '' ? ` ${typeof value === 'boolean' ? (value ? 'Sim' : 'Não') : value}` : ''}
          </p>
        </div>
      )}

      {/* Labels de saída */}
      <div className="flex justify-between px-3 pb-3">
        <span className="text-[10px] font-semibold text-green-600 bg-green-100 rounded px-2 py-0.5">
          Sim
        </span>
        <span className="text-[10px] font-semibold text-red-600 bg-red-100 rounded px-2 py-0.5">
          Não
        </span>
      </div>

      {/* Handle saída Sim (bottom-left) */}
      <Handle
        type="source"
        position={Position.Bottom}
        id="yes"
        style={{ left: '30%' }}
        className="!w-3 !h-3 !bg-green-400 !border-2 !border-white !shadow"
      />

      {/* Handle saída Não (bottom-right) */}
      <Handle
        type="source"
        position={Position.Bottom}
        id="no"
        style={{ left: '70%' }}
        className="!w-3 !h-3 !bg-red-400 !border-2 !border-white !shadow"
      />
    </div>
  )
}
