import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Globe } from '@phosphor-icons/react'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import type { HttpToolPayload } from '../types'
import { NODE_ACCENT } from '../theme'

const ACCENT = NODE_ACCENT.http

const METHOD_COLOR: Record<string, string> = {
  GET: '#22c55e',
  POST: '#f59e0b',
  PUT: '#3b82f6',
  PATCH: '#a78bfa',
  DELETE: '#ef4444',
}

export function HttpToolNode({ data, selected, id }: NodeProps) {
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id] ?? null
  const isRunning = runStatus === 'running'
  const ringClass = runStatus && !isRunning ? nodeRunRing(runStatus) : ''

  const payload = ((data as Record<string, unknown>).payload ?? {}) as HttpToolPayload
  const method = payload.method ?? 'GET'
  const url = payload.url ?? ''
  const toolName = payload.tool_name ?? ((data as Record<string, unknown>).label as string | undefined) ?? 'HTTP Tool'

  let domain = ''
  if (url) {
    try { domain = new URL(url).hostname } catch { domain = url.slice(0, 30) }
  }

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
            : `1px solid rgba(6,182,212,0.25)`,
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

        {/* Header */}
        <div className="flex items-center gap-2 px-3 pt-3 pb-2">
          <div
            className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
            style={{
              background: 'rgba(6,182,212,0.12)',
              border: '1px solid rgba(6,182,212,0.25)',
            }}
          >
            <Globe size={14} color={ACCENT} weight="bold" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[9px] font-medium uppercase tracking-wider" style={{ color: 'rgba(6,182,212,0.6)' }}>
              Ferramenta
            </div>
            <div className="text-[11px] font-semibold text-white truncate">{toolName}</div>
          </div>
        </div>

        {/* Method + URL */}
        <div className="px-3 pb-3 flex items-center gap-1.5">
          <span
            className="text-[9px] font-bold px-1.5 py-0.5 rounded shrink-0"
            style={{
              background: `${METHOD_COLOR[method] ?? ACCENT}18`,
              color: METHOD_COLOR[method] ?? ACCENT,
            }}
          >
            {method}
          </span>
          <span className="text-[10px] text-slate-400 truncate font-mono">
            {domain || 'sem URL'}
          </span>
        </div>
      </div>
    </div>
  )
}
