import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Trash, Plus } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string

type KbDocument = { id: string; title: string; created_at: string; chunk_count: number }
type KbCredential = { id: string; name: string }

export function KnowledgeBaseSection() {
  const { org } = useOrg()
  const qc = useQueryClient()
  const [showForm, setShowForm] = useState(false)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [credentialId, setCredentialId] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  const { data: credentials = [] } = useQuery<KbCredential[]>({
    queryKey: ['ai-credentials', org?.id, 'openai'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ai_agent_credentials')
        .select('id, name')
        .eq('org_id', org!.id)
        .eq('provider', 'openai')
        .order('name')
      if (error) throw error
      return data ?? []
    },
    enabled: !!org?.id,
  })

  const { data: documents = [], isLoading } = useQuery<KbDocument[]>({
    queryKey: ['kb-documents', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('knowledge_base_documents')
        .select('id, title, created_at, knowledge_base_chunks(count)')
        .eq('org_id', org!.id)
        .order('created_at', { ascending: false })
      if (error) throw error
      const rows = (data ?? []) as unknown as Array<{
        id: string
        title: string
        created_at: string
        knowledge_base_chunks: Array<{ count: number }>
      }>
      return rows.map((d) => ({
        id: d.id,
        title: d.title,
        created_at: d.created_at,
        chunk_count: d.knowledge_base_chunks?.[0]?.count ?? 0,
      }))
    },
    enabled: !!org?.id,
  })

  async function handleSave() {
    if (!title.trim() || !content.trim() || !credentialId) {
      toast.error('Preencha título, conteúdo e selecione uma credencial')
      return
    }
    setIsSaving(true)
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const token = sessionData.session?.access_token
      if (!token) {
        toast.error('Sessão expirada. Faça login novamente.')
        return
      }
      const res = await fetch(`${SUPABASE_URL}/functions/v1/knowledge-base-ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ title, content, credential_id: credentialId }),
      })
      const json = await res.json()
      if (!res.ok) {
        toast.error(json.error ?? 'Erro ao processar documento')
        return
      }
      toast.success(`Documento adicionado (${json.chunks_created} pedaços indexados)`)
      setTitle('')
      setContent('')
      setCredentialId('')
      setShowForm(false)
      qc.invalidateQueries({ queryKey: ['kb-documents', org?.id] })
    } catch {
      toast.error('Erro de conexão ao processar documento')
    } finally {
      setIsSaving(false)
    }
  }

  async function handleDelete(id: string) {
    const { error } = await supabase.from('knowledge_base_documents').delete().eq('id', id)
    if (error) {
      toast.error('Erro ao apagar documento')
      return
    }
    qc.invalidateQueries({ queryKey: ['kb-documents', org?.id] })
  }

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      <div className="px-5 py-4 border-b flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold">Base de Conhecimento</h3>
          <p className="text-xs text-muted-foreground">Documentos que o Agente de IA pode consultar</p>
        </div>
        <button
          onClick={() => setShowForm((v) => !v)}
          className="flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
        >
          <Plus size={14} />
          Adicionar documento
        </button>
      </div>

      {showForm && (
        <div className="p-5 border-b flex flex-col gap-3">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Título do documento"
            className="w-full px-3 py-2 text-sm rounded-lg border"
          />
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Cole o texto do documento aqui…"
            rows={8}
            className="w-full px-3 py-2 text-sm rounded-lg border"
          />
          <select
            value={credentialId}
            onChange={(e) => setCredentialId(e.target.value)}
            className="w-full px-3 py-2 text-sm rounded-lg border"
          >
            <option value="">Selecionar credencial OpenAI…</option>
            {credentials.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          <button
            onClick={handleSave}
            disabled={isSaving}
            className="self-start px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
          >
            {isSaving ? 'Processando…' : 'Salvar'}
          </button>
        </div>
      )}

      <div className="p-5 flex flex-col gap-2">
        {isLoading && <p className="text-xs text-muted-foreground">Carregando…</p>}
        {!isLoading && documents.length === 0 && (
          <p className="text-xs text-muted-foreground">Nenhum documento cadastrado ainda.</p>
        )}
        {documents.map((doc) => (
          <div key={doc.id} className="flex items-center justify-between px-3 py-2 rounded-lg border">
            <div>
              <p className="text-sm font-medium">{doc.title}</p>
              <p className="text-xs text-muted-foreground">{doc.chunk_count} pedaços indexados</p>
            </div>
            <button onClick={() => handleDelete(doc.id)} className="text-red-500 hover:text-red-600">
              <Trash size={16} />
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}
