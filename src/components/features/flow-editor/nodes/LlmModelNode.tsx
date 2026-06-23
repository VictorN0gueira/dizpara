import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Robot } from '@phosphor-icons/react'
import { getProvider } from '../ai-providers'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import type { LlmModelPayload } from '../types'

type LlmModelData = {
  label?: string
  payload?: LlmModelPayload
}

const PROVIDER_STYLES: Record<string, { bg: string; text: string; initials: string; ring: string }> = {
  anthropic:  { bg: 'bg-orange-950', text: 'text-orange-300', initials: 'AN', ring: 'border-orange-700' },
  openai:     { bg: 'bg-emerald-950', text: 'text-emerald-300', initials: 'AI', ring: 'border-emerald-700' },
  gemini:     { bg: 'bg-blue-950',   text: 'text-blue-300',   initials: 'GM', ring: 'border-blue-700' },
  groq:       { bg: 'bg-red-950',    text: 'text-red-300',    initials: 'GQ', ring: 'border-red-700' },
  openrouter: { bg: 'bg-purple-950', text: 'text-purple-300', initials: 'OR', ring: 'border-purple-700' },
  deepseek:   { bg: 'bg-teal-950',   text: 'text-teal-300',   initials: 'DS', ring: 'border-teal-700' },
  grok:       { bg: 'bg-slate-800',  text: 'text-slate-200',  initials: 'XA', ring: 'border-slate-600' },
}

export function LlmModelNode({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as LlmModelData
  const payload = nodeData.payload ?? {}
  const provider = payload.provider ? getProvider(payload.provider) : undefined
  const providerStyle = payload.provider ? PROVIDER_STYLES[payload.provider] : undefined
  const modelShort = payload.model_id
    ? (payload.model_id.split('/').pop()?.split('-').slice(0, 3).join('-') ?? payload.model_id)
    : null

  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

  return (
    <div className="relative flex flex-col items-center">
      {/* Source handle at TOP — connects up to AiAgentNode's model port */}
      <Handle
        type="source"
        position={Position.Top}
        id="model-out"
        className="!w-3 !h-3 !bg-blue-500 !border-2 !border-white !shadow"
      />

      {/* Outer circle */}
      <div
        className={`
          w-[108px] h-[108px] rounded-full bg-[#1a1a2e] flex flex-col items-center justify-center gap-1
          border-2 shadow-xl transition-all
          ${runStatus ? nodeRunRing(runStatus)
            : selected
              ? 'border-blue-400 ring-2 ring-blue-400/30 ring-offset-1 ring-offset-[#0d1117]'
              : providerStyle ? `${providerStyle.ring} hover:brightness-110` : 'border-slate-600 hover:border-slate-500'}
        `}
      >
        {/* Provider logo circle */}
        {providerStyle ? (
          <div className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-sm ${providerStyle.bg} ${providerStyle.text} border ${providerStyle.ring}`}>
            {providerStyle.initials}
          </div>
        ) : (
          <div className="w-10 h-10 rounded-full flex items-center justify-center bg-slate-800 border border-slate-600">
            <Robot size={18} weight="bold" className="text-slate-400" />
          </div>
        )}

        <div className="text-center px-1">
          <p className="text-[10px] font-semibold text-white leading-tight truncate w-[90px] text-center">
            {provider?.label ?? 'Modelo de IA'}
          </p>
          {modelShort ? (
            <p className="text-[8px] text-slate-400 truncate w-[90px] text-center leading-tight">
              {modelShort}
            </p>
          ) : (
            <p className="text-[8px] text-slate-500 italic text-center">configurar…</p>
          )}
        </div>
      </div>
    </div>
  )
}
