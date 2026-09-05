import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/shared/lib/supabase'
import { CustomSelect } from '@/shared/ui/custom-select'
import type { DbAiAgentCredential } from '@/shared/types/database'
import type { KnowledgeBaseToolPayload } from './types'

type Props = {
  nodeId: string
  payload: KnowledgeBaseToolPayload
  orgId?: string
  onChangeData: (nodeId: string, newData: Record<string, unknown>) => void
}

const EMBEDDING_PROVIDERS = [
  { key: 'openai', label: 'OpenAI' },
  { key: 'gemini', label: 'Google Gemini' },
  { key: 'groq', label: 'Groq' },
  { key: 'openrouter', label: 'OpenRouter' },
  { key: 'deepseek', label: 'DeepSeek' },
]

export function KnowledgeBaseToolConfigPanel({ nodeId, payload, orgId, onChangeData }: Props) {
  const { data: lockedProvider } = useQuery<string | null>({
    queryKey: ['kb-locked-provider', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('knowledge_base_documents')
        .select('embedding_provider')
        .eq('org_id', orgId!)
        .limit(1)
      if (error) throw error
      const rows = (data ?? []) as unknown as Array<{ embedding_provider: string }>
      return rows.length > 0 ? rows[0].embedding_provider : null
    },
    enabled: !!orgId,
  })

  const selectedProvider = lockedProvider ?? payload.provider ?? ''

  const { data: credentials = [], isError: credentialsError } = useQuery<DbAiAgentCredential[]>({
    queryKey: ['ai-credentials', orgId, selectedProvider],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ai_agent_credentials')
        .select('id, org_id, created_by, provider, name, vault_secret_id, created_at')
        .eq('org_id', orgId!)
        .eq('provider', selectedProvider)
        .order('name')
      if (error) throw error
      return (data ?? []) as DbAiAgentCredential[]
    },
    enabled: !!orgId && !!selectedProvider,
  })

  function patchPayload(partial: Partial<KnowledgeBaseToolPayload>) {
    onChangeData(nodeId, { payload: { ...payload, ...partial } })
  }

  function handleProviderChange(providerKey: string) {
    patchPayload({ provider: providerKey, credential_id: undefined })
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2">
        <label className="text-[11px] font-medium text-slate-500">Provedor de embeddings</label>
        {lockedProvider ? (
          <>
            <div className="text-xs px-3 py-2 rounded-lg border bg-slate-50 text-slate-600">
              {EMBEDDING_PROVIDERS.find((p) => p.key === lockedProvider)?.label ?? lockedProvider}
            </div>
            <p className="text-[10px] text-amber-600">
              Esta organização já tem documentos usando este provider. Apague-os na seção Base de Conhecimento em Configurações pra trocar.
            </p>
          </>
        ) : (
          <CustomSelect
            value={selectedProvider}
            onValueChange={handleProviderChange}
            options={EMBEDDING_PROVIDERS.map((p) => ({ value: p.key, label: p.label }))}
            placeholder="Selecionar provedor…"
            size="sm"
          />
        )}
      </div>

      {selectedProvider && (
        <div className="flex flex-col gap-2">
          <label className="text-[11px] font-medium text-slate-500">Credencial</label>
          {credentialsError ? (
            <p className="text-[11px] text-red-600">Erro ao carregar credenciais — tente recarregar a página.</p>
          ) : credentials.length > 0 ? (
            <CustomSelect
              value={payload.credential_id ?? ''}
              onValueChange={(val) => patchPayload({ credential_id: val })}
              options={credentials.map((c) => ({ value: c.id, label: c.name }))}
              placeholder="Selecionar credencial…"
              size="sm"
            />
          ) : (
            <p className="text-[11px] text-amber-600">
              Nenhuma credencial cadastrada para este provedor. Cadastre uma em um nó "Modelo de IA" primeiro, ou na seção Base de Conhecimento em Configurações.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
