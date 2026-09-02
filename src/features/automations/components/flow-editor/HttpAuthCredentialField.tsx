import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useOrg } from '@/app/providers/OrgContext'
import { supabase } from '@/shared/lib/supabase'
import { CustomSelect } from '@/shared/ui/custom-select'
import type { DbHttpToolCredential } from '@/shared/types/database'

// Fase 26.6 (Ultimate Code Review — ALTO): campo compartilhado entre
// HttpToolConfigPanel.tsx (ferramenta HTTP do agente de IA) e o bloco de
// ação HTTP simples em FlowConfigPanel.tsx — os dois tinham a MESMA
// vulnerabilidade (segredo em texto puro no JSON do fluxo) e agora usam o
// MESMO fluxo de salvar no Vault. Mesmo padrão já usado por
// LlmModelConfigPanel.tsx (save-ai-credential) — aqui sem "provider" e sem
// reuso implícito por tipo, só uma lista de credenciais HTTP do org.

const inputCls = 'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300'
const labelCls = 'block text-xs font-medium text-slate-600 mb-1'
const fieldCls = 'flex flex-col'

export function HttpAuthCredentialField({
  credentialId,
  secretLabel,
  onSaved,
}: {
  /** auth_credential_id atual do payload (undefined = nenhuma credencial salva ainda). */
  credentialId: string | undefined
  /** Rótulo do campo de segredo (ex.: "Token", "Senha", "Valor"). */
  secretLabel: string
  onSaved: (credentialId: string) => void
}) {
  const { org } = useOrg()
  const orgId = org?.id
  const queryClient = useQueryClient()

  const [showForm, setShowForm] = useState(!credentialId)
  const [credLabel, setCredLabel] = useState('')
  const [secretVisible, setSecretVisible] = useState(false)
  const [saving, setSaving] = useState(false)
  const [secretFieldId] = useState(() => `http-secret-${crypto.randomUUID()}`)

  const { data: credentials = [] } = useQuery<DbHttpToolCredential[]>({
    queryKey: ['http-tool-credentials', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('http_tool_credentials')
        .select('id, org_id, created_by, label, vault_secret_id, created_at')
        .eq('org_id', orgId!)
        .order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as DbHttpToolCredential[]
    },
    enabled: !!orgId,
  })

  async function handleSave() {
    const secretInput = document.getElementById(secretFieldId) as HTMLInputElement | null
    const secretValue = secretInput?.value ?? ''
    if (!secretValue.trim()) {
      toast.error(`Informe o valor de "${secretLabel}"`)
      return
    }
    if (!orgId) {
      toast.error('Organização não encontrada')
      return
    }

    setSaving(true)
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const token = sessionData.session?.access_token
      if (!token) {
        toast.error('Sessão expirada. Faça login novamente.')
        return
      }

      const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string
      const res = await fetch(`${SUPABASE_URL}/functions/v1/save-http-tool-credential`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secret: secretValue,
          label: credLabel.trim() || null,
          previous_credential_id: credentialId ?? null,
        }),
      })

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        toast.error(body.error ?? 'Erro ao salvar credencial')
        return
      }

      const result = (await res.json()) as { id?: string }
      await queryClient.refetchQueries({ queryKey: ['http-tool-credentials', orgId] })

      if (result.id) {
        onSaved(result.id)
        setShowForm(false)
      }
      setCredLabel('')
      if (secretInput) secretInput.value = ''
      toast.success('Credencial salva com segurança no Vault')
    } catch {
      toast.error('Erro ao salvar credencial')
    } finally {
      setSaving(false)
    }
  }

  const currentCred = credentials.find(c => c.id === credentialId)

  return (
    <div className={fieldCls}>
      {!showForm && currentCred ? (
        <>
          <label className={labelCls}>Credencial</label>
          <div className="flex items-center gap-2">
            {credentials.length > 1 ? (
              <CustomSelect
                value={credentialId ?? ''}
                onValueChange={(val) => onSaved(val)}
                options={credentials.map(c => ({ value: c.id, label: c.label || 'Sem rótulo' }))}
                size="sm"
              />
            ) : (
              <span className="flex-1 text-sm text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                🔒 {currentCred.label || 'Credencial salva'}
              </span>
            )}
            <button
              type="button"
              onClick={() => setShowForm(true)}
              className="shrink-0 text-xs text-slate-500 hover:text-slate-700 underline"
            >
              Alterar
            </button>
          </div>
        </>
      ) : (
        <>
          <label className={labelCls}>Rótulo (opcional)</label>
          <input
            className={inputCls}
            type="text"
            placeholder="ex: ERP Produção"
            value={credLabel}
            onChange={(e) => setCredLabel(e.target.value)}
          />
          <label className={`${labelCls} mt-2`}>{secretLabel}</label>
          <div className="flex gap-1.5">
            <input
              id={secretFieldId}
              className={inputCls}
              type={secretVisible ? 'text' : 'password'}
              placeholder="••••••••"
              defaultValue=""
            />
            <button
              type="button"
              onClick={() => setSecretVisible(v => !v)}
              className="shrink-0 px-2 text-slate-400 hover:text-slate-600"
            >
              {secretVisible ? 'Ocultar' : 'Ver'}
            </button>
          </div>
          <div className="flex gap-2 mt-2">
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="text-xs font-medium text-white bg-slate-700 hover:bg-slate-800 rounded-lg px-3 py-1.5 disabled:opacity-50"
            >
              {saving ? 'Salvando…' : 'Salvar no Vault'}
            </button>
            {credentialId && (
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="text-xs text-slate-500 hover:text-slate-700"
              >
                Cancelar
              </button>
            )}
          </div>
          <p className="text-[10px] text-slate-400 mt-1">
            O valor é criptografado no Vault — nunca fica salvo em texto puro no fluxo.
          </p>
        </>
      )}
    </div>
  )
}
