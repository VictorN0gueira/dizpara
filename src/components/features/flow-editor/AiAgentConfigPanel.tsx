import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Eye, EyeSlash, CaretDown, CaretRight, Lock } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { useOrg } from '@/contexts/OrgContext'
import { supabase } from '@/lib/supabase'
import { CustomSelect } from '@/components/ui/custom-select'
import { AI_PROVIDERS, getProvider } from './ai-providers'
import type { AiAgentPayload } from './types'
import type { DbAiAgentCredential } from '@/types/database'

// ============================================================
// Props
// ============================================================

type Props = {
  node: { id: string; data: Record<string, unknown> }
  onChangeData: (nodeId: string, newData: Record<string, unknown>) => void
}

// ============================================================
// Helpers de estilo (mesmos do FlowConfigPanel)
// ============================================================

const inputCls =
  'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300'
const textareaCls =
  'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-slate-300'
const labelCls = 'block text-xs font-medium text-slate-600 mb-1'
const fieldCls = 'flex flex-col'

const MAX_SYSTEM_PROMPT = 4000

// ============================================================
// AiAgentConfigPanel
// ============================================================

export function AiAgentConfigPanel({ node, onChangeData }: Props) {
  const { org } = useOrg()
  const orgId = org?.id
  const queryClient = useQueryClient()

  const payload = (node.data.payload ?? {}) as AiAgentPayload

  // Derived state
  const provider = payload.provider ?? 'anthropic'
  const currentProvider = getProvider(provider)
  const models = currentProvider?.models ?? []

  // Advanced section toggle
  const [advancedOpen, setAdvancedOpen] = useState(false)

  // Inline credential form state
  const [showAddCred, setShowAddCred] = useState(false)
  const [credName, setCredName] = useState('')
  const [apiKeyVisible, setApiKeyVisible] = useState(false)
  const [savingCred, setSavingCred] = useState(false)
  // API key is kept in a ref-like pattern: stored only in DOM input value,
  // never mirrored into React state to minimize exposure.
  const [apiKeyFieldId] = useState(() => `api-key-${crypto.randomUUID()}`)

  // Credentials query — filtered by org + provider
  const { data: credentials = [] } = useQuery<DbAiAgentCredential[]>({
    queryKey: ['ai-credentials', orgId, provider],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ai_agent_credentials')
        .select('id, org_id, created_by, provider, name, vault_secret_id, updated_at, created_at')
        .eq('org_id', orgId!)
        .eq('provider', provider)
        .order('name')
      if (error) throw error
      return (data ?? []) as DbAiAgentCredential[]
    },
    enabled: !!orgId,
  })

  // ---- patch helper ----

  function patchPayload(fields: Partial<AiAgentPayload>) {
    onChangeData(node.id, {
      payload: { ...(payload as object), ...fields },
    })
  }

  // ---- provider change ----

  function handleProviderChange(newProvider: string) {
    // Reset model and credential when provider changes
    patchPayload({ provider: newProvider, model_id: undefined, credential_id: undefined })
    setShowAddCred(false)
    setCredName('')
  }

  // ---- model selection ----

  const isCustomModel = payload.model_id
    ? !models.some((m) => m.id === payload.model_id)
    : false

  const modelSelectValue = isCustomModel ? '__custom__' : (payload.model_id ?? '')

  // ---- save credential ----

  async function handleSaveCredential() {
    if (!credName.trim()) {
      toast.error('Informe um nome para a credencial')
      return
    }

    const apiKeyInput = document.getElementById(apiKeyFieldId) as HTMLInputElement | null
    const apiKeyValue = apiKeyInput?.value ?? ''

    if (!apiKeyValue.trim()) {
      toast.error('Informe a chave de API')
      return
    }

    if (!orgId) {
      toast.error('Organização não encontrada')
      return
    }

    setSavingCred(true)
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const token = sessionData.session?.access_token
      if (!token) {
        toast.error('Sessão expirada. Faça login novamente.')
        return
      }

      const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string

      const res = await fetch(`${SUPABASE_URL}/functions/v1/save-ai-credential`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ provider, name: credName.trim(), api_key: apiKeyValue }),
      })

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        toast.error(body.error ?? 'Erro ao salvar credencial')
        return
      }

      const result = (await res.json()) as { id?: string }

      // Invalidate credential list and auto-select the new one
      await queryClient.invalidateQueries({ queryKey: ['ai-credentials', orgId, provider] })

      if (result.id) {
        patchPayload({ credential_id: result.id })
      }

      // Reset form
      setCredName('')
      if (apiKeyInput) apiKeyInput.value = ''
      setShowAddCred(false)
      toast.success('Credencial salva com segurança no Vault')
    } catch {
      toast.error('Erro ao salvar credencial')
    } finally {
      setSavingCred(false)
    }
  }

  // ============================================================
  // Render
  // ============================================================

  return (
    <div className="flex flex-col gap-4">
      {/* Provider */}
      <div className={fieldCls}>
        <label className={labelCls}>Provedor de IA</label>
        <CustomSelect
          value={provider}
          onValueChange={handleProviderChange}
          options={AI_PROVIDERS.map((p) => ({ value: p.key, label: p.label }))}
          size="sm"
        />
      </div>

      {/* Credential */}
      <div className={fieldCls}>
        <label className={labelCls}>Credencial</label>
        {credentials.length > 0 ? (
          <CustomSelect
            value={payload.credential_id ?? ''}
            onValueChange={(val) => patchPayload({ credential_id: val })}
            options={[
              { value: '', label: 'Selecionar credencial…' },
              ...credentials.map((c) => ({ value: c.id, label: c.name })),
            ]}
            size="sm"
          />
        ) : (
          <p className="text-xs text-slate-400 bg-slate-50 rounded-lg px-3 py-2">
            Nenhuma credencial cadastrada para {currentProvider?.label ?? provider}.
          </p>
        )}

        {!showAddCred && (
          <button
            type="button"
            onClick={() => setShowAddCred(true)}
            className="mt-1.5 text-xs text-violet-600 hover:text-violet-800 self-start"
          >
            + Adicionar credencial
          </button>
        )}

        {showAddCred && (
          <div className="mt-2 flex flex-col gap-2 border border-slate-200 rounded-lg p-3 bg-slate-50">
            <div className={fieldCls}>
              <label className={labelCls}>Nome da credencial</label>
              <input
                className={inputCls}
                type="text"
                placeholder="Ex.: Minha chave OpenAI"
                value={credName}
                onChange={(e) => setCredName(e.target.value)}
              />
            </div>
            <div className={fieldCls}>
              <label className={labelCls}>Chave de API</label>
              <div className="relative">
                <input
                  id={apiKeyFieldId}
                  className={`${inputCls} pr-10`}
                  type={apiKeyVisible ? 'text' : 'password'}
                  placeholder="sk-…"
                  autoComplete="off"
                />
                <button
                  type="button"
                  onClick={() => setApiKeyVisible((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  aria-label={apiKeyVisible ? 'Ocultar chave' : 'Mostrar chave'}
                >
                  {apiKeyVisible ? <EyeSlash size={16} /> : <Eye size={16} />}
                </button>
              </div>
              <p className="flex items-center gap-1 mt-1 text-[11px] text-slate-400">
                <Lock size={11} />
                Chave armazenada com segurança (Vault). Nunca aparece nos logs.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleSaveCredential}
                disabled={savingCred}
                className="flex-1 text-xs bg-violet-600 text-white rounded-lg py-1.5 hover:bg-violet-700 disabled:opacity-50 transition-colors"
              >
                {savingCred ? 'Salvando…' : 'Salvar'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAddCred(false)
                  setCredName('')
                }}
                className="flex-1 text-xs border border-slate-200 rounded-lg py-1.5 hover:bg-slate-100 transition-colors"
              >
                Cancelar
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Model */}
      <div className={fieldCls}>
        <label className={labelCls}>Modelo</label>
        <CustomSelect
          value={modelSelectValue}
          onValueChange={(val) => {
            if (val === '__custom__') {
              patchPayload({ model_id: '' })
            } else {
              patchPayload({ model_id: val })
            }
          }}
          options={[
            ...models.map((m) => ({ value: m.id, label: m.label })),
            { value: '__custom__', label: 'Outro (inserir ID…)' },
          ]}
          placeholder="Selecione…"
          size="sm"
        />
        {(isCustomModel || modelSelectValue === '__custom__') && (
          <input
            className={`${inputCls} mt-1`}
            type="text"
            placeholder="ID do modelo (ex.: gpt-4o-mini)"
            value={payload.model_id ?? ''}
            onChange={(e) => patchPayload({ model_id: e.target.value })}
          />
        )}
      </div>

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
          className={textareaCls}
          rows={5}
          maxLength={MAX_SYSTEM_PROMPT}
          placeholder="Você é um assistente prestativo. Responda em português. Use {nome} para personalizar."
          value={payload.system_prompt ?? ''}
          onChange={(e) => patchPayload({ system_prompt: e.target.value })}
        />
        <p className="text-[11px] text-slate-400 mt-1">
          Variáveis disponíveis: {'{nome}'} {'{email}'} {'{telefone}'} {'{status}'} {'{score}'}
        </p>
      </div>

      {/* User Message */}
      <div className={fieldCls}>
        <label className={labelCls}>Mensagem do usuário</label>
        <input
          className={inputCls}
          type="text"
          placeholder="Ex.: {nome} perguntou: {ultima_mensagem}"
          value={payload.user_message ?? ''}
          onChange={(e) => patchPayload({ user_message: e.target.value })}
        />
        <p className="text-[11px] text-slate-400 mt-1">
          Variáveis disponíveis: {'{nome}'} {'{email}'} {'{telefone}'} {'{status}'} {'{score}'}
        </p>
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

            {/* max_tokens */}
            <div className={fieldCls}>
              <div className="flex items-center justify-between mb-1">
                <label className={labelCls} style={{ marginBottom: 0 }}>
                  Máximo de tokens
                </label>
                <span className="text-[11px] text-slate-500 font-medium">
                  {payload.max_tokens ?? 1000}
                </span>
              </div>
              <input
                type="range"
                min={100}
                max={4000}
                step={100}
                value={payload.max_tokens ?? 1000}
                onChange={(e) => patchPayload({ max_tokens: Number(e.target.value) })}
                className="w-full accent-violet-600"
              />
              <div className="flex justify-between text-[10px] text-slate-400">
                <span>100</span>
                <span>4000</span>
              </div>
            </div>

            {/* temperature */}
            <div className={fieldCls}>
              <div className="flex items-center justify-between mb-1">
                <label className={labelCls} style={{ marginBottom: 0 }}>
                  Temperatura
                </label>
                <span className="text-[11px] text-slate-500 font-medium">
                  {(payload.temperature ?? 0.7).toFixed(1)}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.1}
                value={payload.temperature ?? 0.7}
                onChange={(e) => patchPayload({ temperature: Number(e.target.value) })}
                className="w-full accent-violet-600"
              />
              <div className="flex justify-between text-[10px] text-slate-400">
                <span>0 (determinístico)</span>
                <span>1 (criativo)</span>
              </div>
            </div>

            {/* timeout_sec */}
            <div className={fieldCls}>
              <div className="flex items-center justify-between mb-1">
                <label className={labelCls} style={{ marginBottom: 0 }}>
                  Timeout (segundos)
                </label>
                <span className="text-[11px] text-slate-500 font-medium">
                  {payload.timeout_sec ?? 30}s
                </span>
              </div>
              <input
                type="range"
                min={10}
                max={60}
                step={5}
                value={payload.timeout_sec ?? 30}
                onChange={(e) => patchPayload({ timeout_sec: Number(e.target.value) })}
                className="w-full accent-violet-600"
              />
              <div className="flex justify-between text-[10px] text-slate-400">
                <span>10s</span>
                <span>60s</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
