import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { CustomSelect } from '@/components/ui/custom-select'
import type { DbAiAgentCredential } from '@/types/database'
import type { KnowledgeBaseToolPayload } from './types'

type Props = {
  nodeId: string
  payload: KnowledgeBaseToolPayload
  orgId?: string
  onChangeData: (nodeId: string, newData: Record<string, unknown>) => void
}

export function KnowledgeBaseToolConfigPanel({ nodeId, payload, orgId, onChangeData }: Props) {
  const { data: credentials = [] } = useQuery<DbAiAgentCredential[]>({
    queryKey: ['ai-credentials', orgId, 'openai'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ai_agent_credentials')
        .select('id, org_id, created_by, provider, name, vault_secret_id, created_at')
        .eq('org_id', orgId!)
        .eq('provider', 'openai')
        .order('name')
      if (error) throw error
      return (data ?? []) as DbAiAgentCredential[]
    },
    enabled: !!orgId,
  })

  function patchPayload(partial: Partial<KnowledgeBaseToolPayload>) {
    onChangeData(nodeId, { payload: { ...payload, ...partial } })
  }

  return (
    <div className="flex flex-col gap-2">
      <label className="text-[11px] font-medium text-slate-500">Credencial OpenAI (para gerar embeddings)</label>
      {credentials.length > 0 ? (
        <CustomSelect
          value={payload.credential_id ?? ''}
          onValueChange={(val) => patchPayload({ credential_id: val })}
          options={credentials.map((c) => ({ value: c.id, label: c.name }))}
          placeholder="Selecionar credencial…"
          size="sm"
        />
      ) : (
        <p className="text-[11px] text-amber-600">
          Nenhuma credencial OpenAI cadastrada. Cadastre uma em um nó "Modelo de IA" primeiro, ou na seção Base de Conhecimento em Configurações.
        </p>
      )}
    </div>
  )
}
