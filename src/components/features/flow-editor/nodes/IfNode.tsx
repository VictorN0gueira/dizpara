import { Handle, Position, type NodeProps } from '@xyflow/react'
import { GitBranch } from '@phosphor-icons/react'
import type { IfNodeData, IfOperator } from '../types'
import { IF_OPERATORS } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { NodeIssuesBadge } from './NodeIssuesBadge'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'
import { NODE_ACCENT } from '../theme'

const ACCENT = NODE_ACCENT.logic_if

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
