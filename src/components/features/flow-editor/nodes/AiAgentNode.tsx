import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Robot } from '@phosphor-icons/react'
import { getProvider } from '../ai-providers'
import { NodeRunOverlay } from './NodeRunOverlay'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import type { AiAgentPayload } from '../types'

type AiAgentData = {
  label?: string
  payload?: AiAgentPayload
}

const PROVIDER_STYLES: Record<string, { bg: string; text: string; initials: string }> = {
  anthropic:  { bg: 'bg-orange-100',  text: 'text-orange-700', initials: 'AN' },
  openai:     { bg: 'bg-emerald-100', text: 'text-emerald-700', initials: 'AI' },
  gemini:     { bg: 'bg-blue-100',    text: 'text-blue-700',   initials: 'GM' },
  groq:       { bg: 'bg-red-100',     text: 'text-red-700',    initials: 'GQ' },
  openrouter: { bg: 'bg-purple-100',  text: 'text-purple-700', initials: 'OR' },
  deepseek:   { bg: 'bg-teal-100',    text: 'text-teal-700',   initials: 'DS' },
  grok:       { bg: 'bg-slate-100',   text: 'text-slate-700',  initials: 'XA' },
}

export function AiAgentNode({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as AiAgentData
  const payload = nodeData.payload ?? {}
  const provider = payload.provider ? getProvider(payload.provider) : undefined
  const providerStyle = payload.provider ? PROVIDER_STYLES[payload.provider] : undefined
  const modelShort = payload.model_id
    ? payload.model_id.split('/').pop()?.split('-').slice(0, 3).join('-') ?? payload.model_id
    : null

  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

  return (
    <div className="relative flex flex-col items-center">
      <NodeRunOverlay nodeId={id} />

      <Handle
        type="target"
        position={Position.Top}
        className="!w-3 !h-3 !bg-violet-400 !border-2 !border-white !shadow"
      />

      <div
        className={`
          relative w-[132px] h-[132px] rounded-full border-2 border-violet-300 bg-violet-50
          flex flex-col items-center justify-center gap-1 shadow-md transition-shadow
          ${runStatus ? nodeRunRing(runStatus) : selected ? 'ring-2 ring-offset-2 ring-violet-400 shadow-lg' : 'hover:shadow-lg'}
        `}
      >
        {/* Provider logo */}
        {providerStyle ? (
          <div className={`w-11 h-11 rounded-full flex items-center justify-center font-bold text-sm ${providerStyle.bg} ${providerStyle.text}`}>
            {providerStyle.initials}
          </div>
        ) : (
          <div className="w-11 h-11 rounded-full flex items-center justify-center bg-violet-200">
            <Robot size={22} weight="bold" className="text-violet-600" />
          </div>
        )}

        {/* Provider name */}
        <div className="text-center px-2 max-w-full">
          <p className="text-[11px] font-bold text-violet-900 leading-tight truncate w-[110px] text-center">
            {provider?.label ?? 'Agente de IA'}
          </p>
          {modelShort && (
            <p className="text-[9px] text-violet-500 truncate w-[110px] text-center leading-tight">
              {modelShort}
            </p>
          )}
          {!provider && (
            <p className="text-[9px] text-violet-400 italic text-center">configurar…</p>
          )}
        </div>
      </div>

      {/* Label below circle */}
      <div className="mt-1 px-1 py-0.5 rounded-md bg-violet-100 border border-violet-200">
        <p className="text-[9px] font-semibold text-violet-600 uppercase tracking-wider">Agente de IA</p>
      </div>

      <Handle
        type="source"
        position={Position.Bottom}
        className="!w-3 !h-3 !bg-violet-400 !border-2 !border-white !shadow"
      />
    </div>
  )
}
