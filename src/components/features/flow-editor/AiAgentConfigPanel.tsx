import { useRef, useState } from 'react'
import { CaretDown, CaretRight } from '@phosphor-icons/react'
import { VarChips } from './FlowConfigPanel'
import { FLOW_VARS } from './types'
import type { AiAgentPayload } from './types'

type FlowVar = typeof FLOW_VARS[number]

type Props = {
  node: { id: string; data: Record<string, unknown> }
  onChangeData: (nodeId: string, newData: Record<string, unknown>) => void
  vars?: FlowVar[]
}

const inputCls =
  'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300'
const textareaCls =
  'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-slate-300'
const labelCls = 'block text-xs font-medium text-slate-600 mb-1'
const fieldCls = 'flex flex-col'

const MAX_SYSTEM_PROMPT = 4000

export function AiAgentConfigPanel({ node, onChangeData, vars = FLOW_VARS }: Props) {
  const payload = (node.data.payload ?? {}) as AiAgentPayload
  const [advancedOpen, setAdvancedOpen] = useState(false)

  const systemPromptRef = useRef<HTMLTextAreaElement>(null)
  const userMessageRef = useRef<HTMLInputElement>(null)

  function patchPayload(fields: Partial<AiAgentPayload>) {
    onChangeData(node.id, {
      payload: { ...(payload as object), ...fields },
    })
  }

  return (
    <div className="flex flex-col gap-4">
      {/* System Prompt */}
      <div className={fieldCls}>
        <div className="flex items-center justify-between mb-1">
          <label className={labelCls} style={{ marginBottom: 0 }}>
            Prompt do sistema
          </label>
          <span className="text-[11px] text-slate-400">
            {(payload.system_prompt ?? '').length}/{MAX_SYSTEM_PROMPT}
          </span>
        </div>
        <textarea
          ref={systemPromptRef}
          className={textareaCls}
          rows={5}
          maxLength={MAX_SYSTEM_PROMPT}
          placeholder="Você é um assistente prestativo. Responda em português. Use {nome} para personalizar."
          value={payload.system_prompt ?? ''}
          onChange={(e) => patchPayload({ system_prompt: e.target.value })}
        />
        <VarChips
          fieldRef={systemPromptRef}
          onInsert={(val) => patchPayload({ system_prompt: val })}
          vars={vars}
        />
      </div>

      {/* User Message */}
      <div className={fieldCls}>
        <label className={labelCls}>Mensagem do usuário</label>
        <input
          ref={userMessageRef}
          className={inputCls}
          type="text"
          placeholder="Ex.: {nome} perguntou: {ultima_mensagem}"
          value={payload.user_message ?? ''}
          onChange={(e) => patchPayload({ user_message: e.target.value })}
        />
        <VarChips
          fieldRef={userMessageRef as React.RefObject<HTMLInputElement | HTMLTextAreaElement | null>}
          onInsert={(val) => patchPayload({ user_message: val })}
          vars={vars}
        />
      </div>

      {/* Advanced section */}
      <div className="flex flex-col">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          className="flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-700 py-1"
        >
          {advancedOpen ? <CaretDown size={13} /> : <CaretRight size={13} />}
          Configurações avançadas
        </button>

        {advancedOpen && (
          <div className="flex flex-col gap-3 pt-2 pl-2 border-l-2 border-slate-100">
            {/* max_history_turns */}
            <div className={fieldCls}>
              <div className="flex items-center justify-between mb-1">
                <label className={labelCls} style={{ marginBottom: 0 }}>
                  Histórico de turnos
                </label>
                <span className="text-[11px] text-slate-500 font-medium">
                  {payload.max_history_turns ?? 10}
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={20}
                step={1}
                value={payload.max_history_turns ?? 10}
                onChange={(e) => patchPayload({ max_history_turns: Number(e.target.value) })}
                className="w-full accent-violet-600"
              />
              <div className="flex justify-between text-[10px] text-slate-400">
                <span>1</span>
                <span>20</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
