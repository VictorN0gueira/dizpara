import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Robot } from '@phosphor-icons/react'
import { getProvider } from '../ai-providers'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import { ProviderIcon } from '../ProviderIcon'
import type { LlmModelPayload } from '../types'

type LlmModelData = {
  label?: string
  payload?: LlmModelPayload
}

const PROVIDER_BG: Record<string, string> = {
  anthropic:  '#2d1a0e',
  openai:     '#0a1f1c',
  gemini:     '#0a1929',
  groq:       '#1f0800',
  openrouter: '#110a2e',
  deepseek:   '#091a30',
  grok:       '#111111',
}

const PROVIDER_RING: Record<string, string> = {
  anthropic:  '#c2410c',
  openai:     '#166534',
  gemini:     '#1d4ed8',
  groq:       '#b91c1c',
  openrouter: '#6d28d9',
  deepseek:   '#0f766e',
  grok:       '#475569',
}

export function LlmModelNode({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as LlmModelData
  const payload = nodeData.payload ?? {}
  const provider = payload.provider ? getProvider(payload.provider) : undefined
  const modelShort = payload.model_id
    ? (payload.model_id.split('/').pop()?.split('-').slice(0, 3).join('-') ?? payload.model_id)
    : null

  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

  return (
    <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', position: 'relative' }}>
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
          rounded-full flex flex-col items-center justify-center gap-1
          border-2 shadow-xl transition-all
          ${runStatus ? nodeRunRing(runStatus)
            : selected
              ? 'border-blue-400 ring-2 ring-blue-400/30 ring-offset-1 ring-offset-[#0d1117]'
              : 'hover:brightness-110'}
        `}
        style={{
          width: '108px',
          height: '108px',
          background: PROVIDER_BG[payload.provider ?? ''] ?? '#1a1a2e',
          borderColor: (!runStatus && !selected && payload.provider)
            ? (PROVIDER_RING[payload.provider] ?? '#475569')
            : undefined,
        }}
      >
        {/* Provider logo circle */}
        {payload.provider ? (
          <div
            className="w-10 h-10 rounded-full flex items-center justify-center border"
            style={{
              background: PROVIDER_BG[payload.provider] ?? '#1e293b',
              borderColor: PROVIDER_RING[payload.provider] ?? '#475569',
            }}
          >
            <ProviderIcon provider={payload.provider} size={22} />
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
