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

export function AiAgentNode({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as AiAgentData
  const payload = nodeData.payload ?? {}
  const provider = payload.provider ? getProvider(payload.provider) : undefined
  const providerLabel = provider?.label ?? payload.provider ?? null
  const modelLabel = payload.model_id ?? null
  const systemPromptPreview = payload.system_prompt
    ? payload.system_prompt.length > 40
      ? payload.system_prompt.slice(0, 40) + '…'
      : payload.system_prompt
    : null

  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id]

  return (
    <div
      className={`
        relative min-w-[180px] max-w-[240px] rounded-xl border-2 shadow-md transition-shadow
        bg-violet-50 border-violet-300
        ${runStatus ? nodeRunRing(runStatus) : selected ? 'ring-2 ring-offset-1 shadow-lg ring-violet-400' : 'hover:shadow-lg'}
      `}
    >
      <NodeRunOverlay nodeId={id} />

      {/* Handle de entrada (top) */}
      <Handle
        type="target"
        position={Position.Top}
        className="!w-3 !h-3 !bg-violet-400 !border-2 !border-white !shadow"
      />

      {/* Header */}
      <div className="flex items-center gap-2 px-3 pt-3 pb-1">
        <div className="flex items-center justify-center w-7 h-7 rounded-lg bg-violet-200">
          <Robot size={15} weight="bold" className="text-violet-700" />
        </div>
        <p className="text-[10px] font-semibold uppercase tracking-wide text-violet-700">
          Agente de IA
        </p>
      </div>

      {/* Provider + Model */}
      {(providerLabel || modelLabel) ? (
        <div className="px-3 pb-2">
          <p className="text-sm font-semibold truncate text-violet-900">
            {providerLabel ?? 'Provedor'}
          </p>
          {modelLabel && (
            <p className="text-[11px] text-violet-600 truncate">{modelLabel}</p>
          )}
        </div>
      ) : (
        <div className="px-3 pb-2">
          <p className="text-sm font-semibold text-violet-400 italic">Não configurado</p>
        </div>
      )}

      {/* System prompt preview */}
      {systemPromptPreview && (
        <div className="px-3 pb-3">
          <p className="text-[11px] rounded-md px-2 py-1 truncate text-violet-700 bg-violet-200">
            {systemPromptPreview}
          </p>
        </div>
      )}

      {!systemPromptPreview && <div className="pb-3" />}

      {/* Handle de saída (bottom) */}
      <Handle
        type="source"
        position={Position.Bottom}
        className="!w-3 !h-3 !bg-violet-400 !border-2 !border-white !shadow"
      />
    </div>
  )
}
