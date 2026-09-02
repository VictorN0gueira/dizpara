import { useRef, useState } from 'react'
import { CaretDown, CaretRight } from '@phosphor-icons/react'
import { VarChips } from './FlowConfigPanel'
import { FLOW_VARS } from './types'
import type { AiAgentPayload } from './types'
import { supabase } from '@/shared/lib/supabase'
import { useOrg } from '@/app/providers/OrgContext'

type FlowVar = typeof FLOW_VARS[number]

type Props = {
  node: { id: string; data: Record<string, unknown> }
  onChangeData: (nodeId: string, newData: Record<string, unknown>) => void
  vars?: FlowVar[]
  flowId?: string
}

const inputCls =
  'w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300 dark:focus:ring-slate-600'
const textareaCls =
  'w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-200 rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-slate-300 dark:focus:ring-slate-600'
const labelCls = 'block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1'
const fieldCls = 'flex flex-col'

const MAX_SYSTEM_PROMPT = 4000

export function AiAgentConfigPanel({ node, onChangeData, vars = FLOW_VARS, flowId }: Props) {
  const payload = (node.data.payload ?? {}) as AiAgentPayload
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [cleared, setCleared] = useState(false)
  const { org } = useOrg()

  const systemPromptRef = useRef<HTMLTextAreaElement>(null)
  const userMessageRef = useRef<HTMLInputElement>(null)

  function patchPayload(fields: Partial<AiAgentPayload>) {
    onChangeData(node.id, {
      payload: { ...(payload as object), ...fields },
    })
  }

  async function handleClearHistory() {
    if (!flowId || !org?.id) return
    setClearing(true)
    await supabase
      .from('ai_agent_messages')
      .delete()
      .eq('flow_id', flowId)
      .eq('node_id', node.id)
      .eq('org_id', org.id)
    setClearing(false)
    setCleared(true)
    setTimeout(() => setCleared(false), 2000)
  }

  return (
    <div className="flex flex-col gap-4">
      {/* System Prompt */}
      <div className={fieldCls}>
        <div className="flex items-center justify-between mb-1">
          <label className={labelCls} style={{ marginBottom: 0 }}>
            Prompt do sistema
          </label>
          <span className="text-[11px] text-slate-400 dark:text-slate-500">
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
        {!payload.system_prompt?.trim() && (
          <p className="text-[10px] text-amber-600 dark:text-amber-400 mt-0.5">
            Prompt vazio. O agente pode ter respostas inconsistentes sem instruções.
          </p>
        )}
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
          className="flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 py-1"
        >
          {advancedOpen ? <CaretDown size={13} /> : <CaretRight size={13} />}
          Configurações avançadas
        </button>

        {advancedOpen && (
          <div className="flex flex-col gap-3 pt-2 pl-2 border-l-2 border-slate-100 dark:border-slate-700">
            {/* use_history toggle */}
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-slate-600 dark:text-slate-300">Manter histórico de conversa</p>
                <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">Por padrão cada execução é independente</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={payload.use_history ?? false}
                onClick={() => patchPayload({ use_history: !(payload.use_history ?? false) })}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                  (payload.use_history ?? false) ? 'bg-violet-600' : 'bg-slate-200 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                    (payload.use_history ?? false) ? 'translate-x-[18px]' : 'translate-x-[3px]'
                  }`}
                />
              </button>
            </div>

            {/* max_history_turns — only when history is enabled */}
            {(payload.use_history ?? false) && (
              <div className={fieldCls}>
                <div className="flex items-center justify-between mb-1">
                  <label className={labelCls} style={{ marginBottom: 0 }}>
                    Histórico de turnos
                  </label>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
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
                <div className="flex justify-between text-[10px] text-slate-400 dark:text-slate-500">
                  <span>1</span>
                  <span>20</span>
                </div>
              </div>
            )}

            {/* Clear history button */}
            {flowId && (
              <button
                type="button"
                onClick={handleClearHistory}
                disabled={clearing}
                className="text-xs text-red-400 hover:text-red-600 dark:text-red-500 dark:hover:text-red-400 flex items-center gap-1 py-0.5 transition-colors disabled:opacity-50 self-start"
              >
                {cleared ? '✓ Histórico limpo' : clearing ? 'Limpando...' : '↺ Limpar histórico deste nó'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
