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
  anthropic:  '#1c0d04',
  openai:     '#051f17',
  gemini:     '#070f1f',
  groq:       '#180500',
  openrouter: '#0d0621',
  deepseek:   '#061228',
  grok:       '#0d0d0d',
}

const PROVIDER_RING: Record<string, string> = {
  anthropic:  '#d4520f',
  openai:     '#16a34a',
  gemini:     '#3b82f6',
  groq:       '#ef4444',
  openrouter: '#7c3aed',
  deepseek:   '#3b82f6',
  grok:       '#4b5563',
}

const PROVIDER_LABEL: Record<string, string> = {
  anthropic:  'Anthropic',
  openai:     'OpenAI',
  gemini:     'Google',
  groq:       'Groq',
  openrouter: 'OpenRouter',
  deepseek:   'DeepSeek',
  grok:       'xAI Grok',
}

const NODE_SIZE = 72

function truncateModel(model: string): string {
  return model.length <= 16 ? model : model.slice(0, 14) + '…'
}

export function LlmModelNode({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as LlmModelData
  const payload = nodeData.payload ?? {}
  const providerKey = payload.provider ?? ''
  getProvider(providerKey)

  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

  const bg          = PROVIDER_BG[providerKey]    ?? '#111827'
  const ring        = PROVIDER_RING[providerKey]  ?? '#4b5563'
  const providerLabel = PROVIDER_LABEL[providerKey] ?? providerKey
  const modelId     = payload.custom_model || payload.model_id || ''

  const borderColor = selected ? '#60a5fa' : ring
  const boxShadow = selected
    ? `0 0 0 3px #60a5fa28, 0 8px 28px rgba(0,0,0,.6)`
    : `0 0 20px ${ring}60, 0 6px 24px rgba(0,0,0,.55), inset 0 1px 0 #ffffff0a`

  return (
    <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
      <Handle
        type="source"
        position={Position.Top}
        id="model-out"
        style={{
          top: -5,
          width: 10,
          height: 10,
          background: '#3b82f6',
          border: '2px solid #1e293b',
          boxShadow: '0 1px 4px rgba(0,0,0,.5)',
        }}
      />

      <div
        className={`
          rounded-full flex items-center justify-center
          transition-all duration-200 cursor-default
          ${runStatus === 'running'
            ? 'flow-node-running'
            : runStatus
              ? nodeRunRing(runStatus)
              : selected
                ? 'ring-2 ring-blue-400 ring-offset-2 ring-offset-[#0d1117]'
                : 'hover:scale-[1.05] hover:brightness-110'
          }
        `}
        style={{
          width:  NODE_SIZE,
          height: NODE_SIZE,
          background: `radial-gradient(ellipse at 38% 30%, rgba(255,255,255,.07) 0%, rgba(0,0,0,0) 65%), ${bg}`,
          border: `2px solid ${borderColor}`,
          boxShadow,
        }}
      >
        {providerKey
          ? <ProviderIcon provider={providerKey} size={32} />
          : <Robot size={26} weight="bold" color="#64748b" />
        }
      </div>

      {/* Provider + model label abaixo do círculo */}
      <div style={{ textAlign: 'center', pointerEvents: 'none' }}>
        {providerLabel && (
          <p style={{
            fontSize: 9,
            fontWeight: 700,
            color: ring,
            letterSpacing: '0.08em',
            lineHeight: 1.3,
            textTransform: 'uppercase',
          }}>
            {providerLabel}
          </p>
        )}
        {modelId && (
          <p style={{
            fontSize: 9,
            color: '#94a3b8',
            lineHeight: 1.2,
            fontFamily: 'monospace',
            marginTop: 1,
          }}>
            {truncateModel(modelId)}
          </p>
        )}
      </div>
    </div>
  )
}
