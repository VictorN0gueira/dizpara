import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Robot } from '@phosphor-icons/react'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'

export function AiAgentNode({ id, data, selected }: NodeProps) {
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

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

        {/* Port labels row */}
        <div className="grid grid-cols-3 gap-0 px-0 pt-2.5 pb-5">
          <div className="flex flex-col items-center gap-0.5 px-1">
            <p className="text-[9px] font-medium text-blue-400 text-center leading-tight">
              Modelo de IA<span className="text-red-400">*</span>
            </p>
            <div className="w-2 h-2 rounded-sm bg-blue-600/60 border border-blue-500/60 mt-0.5" />
          </div>
          <div className="flex flex-col items-center gap-0.5 px-1">
            <p className="text-[9px] font-medium text-emerald-400 text-center leading-tight">Memória</p>
            <div className="w-2 h-2 rounded-sm bg-emerald-600/40 border border-emerald-500/40 mt-0.5" />
          </div>
          <div className="flex flex-col items-center gap-0.5 px-1">
            <p className="text-[9px] font-medium text-amber-400 text-center leading-tight">Ferramentas</p>
            <div className="w-2 h-2 rounded-sm bg-amber-600/40 border border-amber-500/40 mt-0.5" />
          </div>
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
