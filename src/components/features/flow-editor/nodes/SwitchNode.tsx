import { Handle, Position, type NodeProps } from '@xyflow/react'
import { ArrowsSplit } from '@phosphor-icons/react'
import { MAX_SWITCH_CASES, type SwitchNodeData } from '../types'
import { NodeRunOverlay } from './NodeRunOverlay'
import { NodeIssuesBadge } from './NodeIssuesBadge'
import { useFlowRun } from '../FlowRunContext'
import { NodeCard } from './NodeCard'
import { NODE_ACCENT } from '../theme'

const ACCENT = NODE_ACCENT.logic_switch

export function SwitchNode({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as SwitchNodeData
  const field = nodeData.field ?? ''
  const cases = nodeData.cases ?? []
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

  // Fase 25.3: tinha que renderizar (e dar Handle a) TODOS os cases que o
  // painel permite configurar — MAX_SWITCH_CASES é a fonte única.
  const visibleCases = cases.slice(0, MAX_SWITCH_CASES)
  const totalHandles = visibleCases.length + 1

  return (
    <NodeCard accentColor={ACCENT} selected={selected} runStatus={runStatus} minWidth={200} maxWidth={260}>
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
        {cases.length > MAX_SWITCH_CASES && (
          <span className="text-[10px] text-slate-400 dark:text-slate-500 self-center">
            +{cases.length - MAX_SWITCH_CASES}…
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
