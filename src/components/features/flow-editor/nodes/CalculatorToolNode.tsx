import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Calculator } from '@phosphor-icons/react'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import type { CalculatorToolPayload } from '../types'

const ACCENT = '#eab308'

export function CalculatorToolNode({ data, selected, id }: NodeProps) {
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id] ?? null
  const isRunning = runStatus === 'running'
  const ringClass = runStatus && !isRunning ? nodeRunRing(runStatus) : ''

  const payload = ((data as Record<string, unknown>).payload ?? {}) as CalculatorToolPayload
  const toolName = payload.tool_name ?? ((data as Record<string, unknown>).label as string | undefined) ?? 'Calculadora'

  return (
    <div
      className={`rounded-xl ${ringClass} ${isRunning ? 'flow-node-running' : ''}`}
      style={{ minWidth: 140, maxWidth: 180 }}
    >
      <div
        className="rounded-xl overflow-hidden"
        style={{
          background: '#0a1628',
          border: selected
            ? `2px solid ${ACCENT}`
            : `1px solid rgba(234,179,8,0.25)`,
          boxShadow: selected
            ? `0 0 0 1px ${ACCENT}33, 0 8px 24px rgba(0,0,0,0.5)`
            : '0 4px 16px rgba(0,0,0,0.35)',
        }}
      >
        <Handle
          type="source"
          position={Position.Top}
          id="tool-out"
          style={{
            top: -5,
            width: 10,
            height: 10,
            background: ACCENT,
            border: '2px solid #1e293b',
            boxShadow: `0 0 6px ${ACCENT}80`,
          }}
        />

        <div className="flex items-center gap-2 px-3 pt-3 pb-2">
          <div
            className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
            style={{
              background: 'rgba(234,179,8,0.12)',
              border: '1px solid rgba(234,179,8,0.25)',
            }}
          >
            <Calculator size={14} color={ACCENT} weight="bold" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[9px] font-medium uppercase tracking-wider" style={{ color: 'rgba(234,179,8,0.6)' }}>
              Ferramenta
            </div>
            <div className="text-[11px] font-semibold text-white truncate">{toolName}</div>
          </div>
        </div>

        <div className="px-3 pb-3">
          <span className="text-[10px] text-slate-400">Aritmética básica</span>
        </div>
      </div>
    </div>
  )
}
