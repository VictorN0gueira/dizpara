import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Robot, Brain, Wrench } from '@phosphor-icons/react'
import { NodeRunOverlay } from './NodeRunOverlay'
import { NodeIssuesBadge } from './NodeIssuesBadge'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import { useFlowEditorCtx } from '../FlowEditorContext'
import type { PortType } from '../FlowEditorContext'
import type { AiAgentPayload } from '../types'
import { NODE_ACCENT } from '../theme'

const ACCENT = NODE_ACCENT.ai_agent

type AiAgentData = { payload?: AiAgentPayload }

const PORT_CONFIG: Array<{
  id: PortType
  label: string
  required: boolean
  color: string
  Icon: React.ElementType
}> = [
  { id: 'model',  label: 'Modelo',      required: true,  color: '#60a5fa', Icon: Robot  },
  { id: 'memory', label: 'Memória',      required: false, color: '#34d399', Icon: Brain  },
  { id: 'tools',  label: 'Ferramentas',  required: false, color: '#fbbf24', Icon: Wrench },
]

export function AiAgentNode({ id, data, selected }: NodeProps) {
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]
  const { onPortClick } = useFlowEditorCtx()
  const nodeData = data as unknown as AiAgentData
  const payload = nodeData.payload ?? {}

  const promptPreview = payload.system_prompt
    ? payload.system_prompt.slice(0, 48) + (payload.system_prompt.length > 48 ? '…' : '')
    : null

  return (
    <div className={`relative w-[230px] rounded-xl ${runStatus === 'running' ? 'flow-node-running' : ''}`}>
      <NodeRunOverlay nodeId={id} />
      <NodeIssuesBadge nodeId={id} />

      <Handle
        type="target"
        position={Position.Top}
        id="input"
        style={{ background: '#64748b' }}
        className="!w-3 !h-3 !border-2 !border-slate-800 !shadow"
      />

      <div
        className={`
          rounded-xl overflow-hidden
          bg-[#16213e] dark:bg-[#0f172a]
          transition-all duration-150
          ${runStatus === 'running'
            ? ''
            : runStatus
              ? nodeRunRing(runStatus)
              : selected
                ? 'shadow-[0_0_20px_rgba(139,92,246,0.35)]'
                : 'shadow-[0_4px_20px_rgba(0,0,0,0.5)] hover:shadow-[0_6px_28px_rgba(0,0,0,0.6)]'
          }
        `}
        style={{
          border: selected
            ? '1px solid rgba(139,92,246,0.6)'
            : '1px solid rgba(139,92,246,0.2)',
          borderLeft: `3px solid ${ACCENT}`,
        }}
      >
        {/* Header */}
        <div className="flex items-center gap-2.5 px-3 py-2.5 border-b border-slate-700/50">
          <div
            className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
            style={{ background: 'rgba(139,92,246,0.20)', border: '1px solid rgba(139,92,246,0.35)' }}
          >
            <Robot size={17} weight="bold" style={{ color: ACCENT }} />
          </div>
          <div className="min-w-0 flex-1">
            <p
              className="text-[9px] font-bold uppercase tracking-[0.12em] leading-none mb-0.5"
              style={{ color: ACCENT }}
            >
              Agente IA
            </p>
            <p className="text-[13px] font-semibold text-white leading-tight truncate">
              Agente de IA
            </p>
          </div>
        </div>

        {/* Prompt preview */}
        <div className="px-3 py-2 border-b border-slate-700/30">
          {promptPreview ? (
            <p className="text-[10px] text-slate-400 leading-relaxed line-clamp-2">
              {promptPreview}
            </p>
          ) : (
            <p className="text-[10px] text-slate-600 italic">
              Sem prompt configurado
            </p>
          )}
        </div>

        {/* Port buttons */}
        <div className="grid grid-cols-3 px-2 pt-2.5 pb-5">
          {PORT_CONFIG.map((port) => (
            <div key={port.id} className="flex flex-col items-center gap-1.5">
              <port.Icon size={11} style={{ color: port.color }} />
              <p
                className="text-[8px] font-medium text-center leading-tight"
                style={{ color: port.color }}
              >
                {port.label}{port.required && <span className="text-red-400">*</span>}
              </p>
              <button
                className="nodrag nopan w-5 h-5 rounded-full flex items-center justify-center text-white font-bold transition-all hover:scale-110 active:scale-95"
                style={{
                  background: `${port.color}18`,
                  border: `1.5px solid ${port.color}55`,
                  fontSize: '14px',
                  lineHeight: 1,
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

      <Handle type="target" position={Position.Bottom} id="model"
        style={{ left: '16.5%', background: '#60a5fa' }}
        className="!w-3 !h-3 !border-2 !border-slate-800 !shadow" />
      <Handle type="target" position={Position.Bottom} id="memory"
        style={{ left: '50%', background: '#34d399' }}
        className="!w-3 !h-3 !border-2 !border-slate-800 !shadow" />
      <Handle type="target" position={Position.Bottom} id="tools"
        style={{ left: '83.5%', background: '#fbbf24' }}
        className="!w-3 !h-3 !border-2 !border-slate-800 !shadow" />

      <Handle type="source" position={Position.Right} id="output"
        style={{ background: '#64748b' }}
        className="!w-3 !h-3 !border-2 !border-slate-800 !shadow" />
    </div>
  )
}
