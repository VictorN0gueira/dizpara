import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Robot } from '@phosphor-icons/react'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import { useFlowEditorCtx } from '../FlowEditorContext'
import type { PortType } from '../FlowEditorContext'

const PORT_CONFIG: Array<{ id: PortType; label: string; required: boolean; color: string; hoverBg: string; border: string }> = [
  { id: 'model', label: 'Modelo de IA', required: true, color: '#60a5fa', hoverBg: 'rgba(37,99,235,0.25)', border: 'rgba(59,130,246,0.5)' },
  { id: 'memory', label: 'Memória', required: false, color: '#34d399', hoverBg: 'rgba(4,120,87,0.2)', border: 'rgba(16,185,129,0.4)' },
  { id: 'tools', label: 'Ferramentas', required: false, color: '#fbbf24', hoverBg: 'rgba(120,53,15,0.2)', border: 'rgba(245,158,11,0.4)' },
]

export function AiAgentNode({ id, data, selected }: NodeProps) {
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]
  const { onPortClick } = useFlowEditorCtx()

  // Suppress unused warning — data is part of NodeProps
  void data

  return (
    <div className="relative w-[220px]">
      <NodeRunOverlay nodeId={id} />

      {/* Flow input — top */}
      <Handle
        type="target"
        position={Position.Top}
        id="input"
        className="!w-3 !h-3 !bg-slate-500 !border-2 !border-white !shadow"
      />

      {/* Card */}
      <div
        className={`
          rounded-xl bg-[#1a1a2e] border shadow-xl overflow-hidden
          ${runStatus ? nodeRunRing(runStatus) : selected
            ? 'border-violet-500 ring-1 ring-violet-500/50'
            : 'border-slate-700/80 hover:border-slate-600'}
        `}
      >
        {/* Header */}
        <div className="flex items-center gap-2.5 px-3 py-2.5 border-b border-slate-700/50 bg-[#16213e]">
          <div className="w-8 h-8 rounded-lg bg-violet-900/60 border border-violet-700/40 flex items-center justify-center shrink-0">
            <Robot size={16} weight="bold" className="text-violet-400" />
          </div>
          <div className="min-w-0">
            <p className="text-[9px] text-slate-500 uppercase tracking-widest font-medium">Agente</p>
            <p className="text-sm font-semibold text-white leading-tight truncate">Agente de IA</p>
          </div>
        </div>

        {/* Port buttons row */}
        <div className="grid grid-cols-3 px-0 pt-2.5 pb-5">
          {PORT_CONFIG.map((port) => (
            <div key={port.id} className="flex flex-col items-center gap-1 px-1">
              <p className="text-[9px] font-medium text-center leading-tight" style={{ color: port.color }}>
                {port.label}{port.required && <span className="text-red-400">*</span>}
              </p>
              <button
                className="nodrag nopan w-5 h-5 rounded-full flex items-center justify-center text-white font-bold leading-none transition-all mt-0.5 hover:scale-110 active:scale-95"
                style={{
                  background: port.hoverBg,
                  border: `1.5px solid ${port.border}`,
                  fontSize: '14px',
                }}
                onClick={(e) => { e.stopPropagation(); onPortClick(id, port.id) }}
                title={`Adicionar ${port.label}`}
              >
                +
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Sub-node target handles — bottom, one per column */}
      <Handle
        type="target"
        position={Position.Bottom}
        id="model"
        style={{ left: '16.5%' }}
        className="!w-3 !h-3 !bg-blue-500 !border-2 !border-white !shadow"
      />
      <Handle
        type="target"
        position={Position.Bottom}
        id="memory"
        style={{ left: '50%' }}
        className="!w-3 !h-3 !bg-emerald-500 !border-2 !border-white !shadow"
      />
      <Handle
        type="target"
        position={Position.Bottom}
        id="tools"
        style={{ left: '83.5%' }}
        className="!w-3 !h-3 !bg-amber-500 !border-2 !border-white !shadow"
      />

      {/* Flow output — right */}
      <Handle
        type="source"
        position={Position.Right}
        id="output"
        className="!w-3 !h-3 !bg-slate-400 !border-2 !border-white !shadow"
      />
    </div>
  )
}
