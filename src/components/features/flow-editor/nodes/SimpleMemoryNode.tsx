import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Brain } from '@phosphor-icons/react'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import type { SimpleMemoryPayload } from '../types'

const ACCENT = '#8b5cf6'

export function SimpleMemoryNode({ data, selected, id }: NodeProps) {
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id] ?? null
  const isRunning = runStatus === 'running'
  const ringClass = runStatus && !isRunning ? nodeRunRing(runStatus) : ''

  const payload = ((data as Record<string, unknown>).payload ?? {}) as SimpleMemoryPayload
  const windowSize = payload.window_size ?? 10

  return (
    <div
      className={`rounded-xl ${ringClass} ${isRunning ? 'flow-node-running' : ''}`}
      style={{ minWidth: 130, maxWidth: 170 }}
    >
      <div
        className="rounded-xl overflow-hidden"
        style={{
          background: '#0a1628',
          border: selected
            ? `2px solid ${ACCENT}`
            : `1px solid rgba(139,92,246,0.3)`,
          boxShadow: selected
            ? `0 0 0 1px ${ACCENT}33, 0 8px 24px rgba(0,0,0,0.5)`
            : '0 4px 16px rgba(0,0,0,0.35)',
        }}
      >
        <Handle
          type="source"
          position={Position.Top}
          id="memory-out"
          style={{
            top: -5,
            width: 10,
            height: 10,
            background: ACCENT,
            border: '2px solid #1e293b',
            boxShadow: `0 0 6px ${ACCENT}80`,
          }}
        />

        {/* Header */}
        <div className="flex items-center gap-2 px-3 pt-3 pb-2">
          <div
            className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
            style={{
              background: 'rgba(139,92,246,0.12)',
              border: '1px solid rgba(139,92,246,0.3)',
            }}
          >
            <Brain size={14} color={ACCENT} weight="bold" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[9px] font-medium uppercase tracking-wider" style={{ color: 'rgba(139,92,246,0.7)' }}>
              Memória
            </div>
            <div className="text-[11px] font-semibold text-white truncate">Simples</div>
          </div>
        </div>

        {/* Window size */}
        <div className="px-3 pb-3">
          <div
            className="flex items-center gap-1.5 rounded-lg px-2 py-1"
            style={{ background: 'rgba(139,92,246,0.08)', border: '1px solid rgba(139,92,246,0.15)' }}
          >
            <span className="text-[10px] text-slate-400">Histórico:</span>
            <span className="text-[11px] font-semibold" style={{ color: ACCENT }}>
              {windowSize} msg
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
