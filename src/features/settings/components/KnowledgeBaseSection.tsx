import { useState, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Trash, Plus, Eye, EyeSlash, Lock, Download } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/shared/lib/supabase'
import { useOrg } from '@/app/providers/OrgContext'
import { CustomSelect } from '@/shared/ui/custom-select'
import { useAlertDialog } from '@/shared/ui/alert-dialog'

const inputCls =
  'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300'
const labelCls = 'block text-xs font-medium text-slate-600 mb-1'
const fieldCls = 'flex flex-col'

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string
const KB_FILES_BUCKET = 'knowledge-base-files'
const MAX_TEXT_LENGTH = 50000
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024
// Fase 13 da auditoria (13.10): espelha MAX_DOCUMENTS_PER_ORG de
// supabase/functions/knowledge-base-ingest/index.ts — antes o teto só
// existia no backend, e o usuário só descobria depois de preencher o
// formulário inteiro e receber um 400 de "limite atingido".
const MAX_DOCUMENTS_PER_ORG = 20
const ALLOWED_EXTENSIONS = ['pdf', 'txt', 'md']

const EMBEDDING_PROVIDERS = [
  { key: 'openai', label: 'OpenAI' },
  { key: 'gemini', label: 'Google Gemini' },
  { key: 'groq', label: 'Groq' },
  { key: 'openrouter', label: 'OpenRouter' },
  { key: 'deepseek', label: 'DeepSeek' },
]

type KbDocument = { id: string; title: string; created_at: string; chunk_count: number; storage_path: string | null }
type KbCredential = { id: string; name: string }

export function KnowledgeBaseSection() {
  const { org } = useOrg()
  const { confirm, dialog } = useAlertDialog()
  const qc = useQueryClient()
  const [showForm, setShowForm] = useState(false)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [provider, setProvider] = useState('')
  const [credentialId, setCredentialId] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  // Inline credential form state (mirrors LlmModelConfigPanel.tsx)
  const [showAddCred, setShowAddCred] = useState(false)
  const [credName, setCredName] = useState('')
  const [apiKeyVisible, setApiKeyVisible] = useState(false)
  const [savingCred, setSavingCred] = useState(false)
  const [apiKeyFieldId] = useState(() => `kb-api-key-${crypto.randomUUID()}`)

  const { data: lockedProvider } = useQuery<string | null>({
    queryKey: ['kb-locked-provider', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('knowledge_base_documents')
        .select('embedding_provider')
        .eq('org_id', org!.id)
        .limit(1)
      if (error) throw error
      const rows = (data ?? []) as unknown as Array<{ embedding_provider: string }>
      return rows.length > 0 ? rows[0].embedding_provider : null
    },
    enabled: !!org?.id,
  })

  const selectedProvider = lockedProvider ?? provider

  function handleProviderChange(providerKey: string) {
    setProvider(providerKey)
    setCredentialId('')
  }

  const { data: credentials = [], refetch: refetchCredentials } = useQuery<KbCredential[]>({
    queryKey: ['ai-credentials', org?.id, selectedProvider],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ai_agent_credentials')
        .select('id, name')
        .eq('org_id', org!.id)
        .eq('provider', selectedProvider)
        .order('name')
      if (error) throw error
      return data ?? []
    },
    enabled: !!org?.id && !!selectedProvider,
  })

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
    if (!org?.id) {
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
      const res = await fetch(`${SUPABASE_URL}/functions/v1/save-ai-credential`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: selectedProvider, name: credName.trim(), api_key: apiKeyValue }),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        toast.error(body.error ?? 'Erro ao salvar credencial')
        return
      }
      const result = (await res.json()) as { id?: string }
      await refetchCredentials()
      if (result.id) setCredentialId(result.id)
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

  const { data: documents = [], isLoading } = useQuery<KbDocument[]>({
    queryKey: ['kb-documents', org?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('knowledge_base_documents')
        .select('id, title, created_at, storage_path, knowledge_base_chunks(count)')
        .eq('org_id', org!.id)
        .order('created_at', { ascending: false })
      if (error) throw error
      const rows = (data ?? []) as unknown as Array<{
        id: string
        title: string
        created_at: string
        storage_path: string | null
        knowledge_base_chunks: Array<{ count: number }>
      }>
      return rows.map((d) => ({
        id: d.id,
        title: d.title,
        created_at: d.created_at,
        chunk_count: d.knowledge_base_chunks?.[0]?.count ?? 0,
        storage_path: d.storage_path,
      }))
    },
    enabled: !!org?.id,
  })

  function handleContentChange(value: string) {
    setContent(value)
    if (value && file) {
      setFile(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const selected = e.target.files?.[0] ?? null
    if (!selected) {
      setFile(null)
      return
    }
    const ext = selected.name.split('.').pop()?.toLowerCase() ?? ''
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      toast.error('Tipo de arquivo não suportado. Use PDF, TXT ou MD.')
      e.target.value = ''
      return
    }
    if (selected.size > MAX_FILE_SIZE_BYTES) {
      toast.error('Arquivo excede o limite de 5MB.')
      e.target.value = ''
      return
    }
    setFile(selected)
    setContent('')
  }

  async function handleSave() {
    if (!title.trim()) {
      toast.error('Informe um título')
      return
    }
    if (!content.trim() && !file) {
      toast.error('Cole um texto ou selecione um arquivo')
      return
    }
    if (content.length > MAX_TEXT_LENGTH) {
      toast.error(`Texto excede o limite de ${MAX_TEXT_LENGTH} caracteres`)
      return
    }
    if (!credentialId) {
      toast.error('Selecione uma credencial')
      return
    }
    if (!org?.id) {
      toast.error('Organização não encontrada')
      return
    }
    setIsSaving(true)
    // Fase 13 da auditoria (13.10): declarado FORA do try — uma falha de
    // rede no fetch() do ingest (timeout, DNS, conexão caída) pulava direto
    // pro catch sem passar pelo cleanup de storagePath (que só existia no
    // branch `!res.ok`), deixando o arquivo recém-enviado órfão pra sempre
    // no bucket. Agora o catch também tem acesso pra limpar.
    let storagePath: string | undefined
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const token = sessionData.session?.access_token
      if (!token) {
        toast.error('Sessão expirada. Faça login novamente.')
        return
      }

      let fileName: string | undefined
      if (file) {
        const path = `${org.id}/${crypto.randomUUID()}-${file.name}`
        const { error: uploadErr } = await supabase.storage
          .from(KB_FILES_BUCKET)
          .upload(path, file, { contentType: file.type || 'application/octet-stream' })
        if (uploadErr) {
          toast.error(`Erro ao enviar arquivo: ${uploadErr.message}`)
          return
        }
        storagePath = path
        fileName = file.name
      }

      const res = await fetch(`${SUPABASE_URL}/functions/v1/knowledge-base-ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(
          file
            ? { title, storage_path: storagePath, file_name: fileName, credential_id: credentialId }
            : { title, content, credential_id: credentialId },
        ),
      })
      const json = await res.json()
      if (!res.ok) {
        if (storagePath) await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
        toast.error(json.error ?? 'Erro ao processar documento')
        return
      }
      toast.success(`Documento adicionado (${json.chunks_created} pedaços indexados)`)
      setTitle('')
      setContent('')
      setFile(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
      setCredentialId('')
      setShowForm(false)
      qc.invalidateQueries({ queryKey: ['kb-documents', org?.id] })
      qc.invalidateQueries({ queryKey: ['kb-locked-provider', org?.id] })
    } catch {
      if (storagePath) await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
      toast.error('Erro de conexão ao processar documento')
    } finally {
      setIsSaving(false)
    }
  }

  async function handleDelete(id: string, storagePath: string | null) {
    const { error } = await supabase.from('knowledge_base_documents').delete().eq('id', id)
    if (error) {
      toast.error('Erro ao apagar documento')
      return
    }
    if (storagePath) {
      const { error: storageErr } = await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
      if (storageErr) {
        toast.error('Documento apagado, mas o arquivo original pode ter ficado no armazenamento')
      }
    }
    qc.invalidateQueries({ queryKey: ['kb-documents', org?.id] })
    qc.invalidateQueries({ queryKey: ['kb-locked-provider', org?.id] })
  }

  async function handleDownload(storagePath: string) {
    const { data, error } = await supabase.storage.from(KB_FILES_BUCKET).createSignedUrl(storagePath, 60)
    if (error || !data?.signedUrl) {
      toast.error('Erro ao gerar link de download')
      return
    }
    window.open(data.signedUrl, '_blank', 'noopener,noreferrer')
  }

  return (
    <div className="bg-card border rounded-2xl overflow-hidden">
      {dialog}
      <div className="px-5 py-4 border-b flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold">Base de Conhecimento</h3>
          <p className="text-xs text-muted-foreground">
            Documentos que o Agente de IA pode consultar · {documents.length}/{MAX_DOCUMENTS_PER_ORG}
          </p>
        </div>
        <button
          onClick={() => setShowForm((v) => !v)}
          disabled={documents.length >= MAX_DOCUMENTS_PER_ORG}
          title={documents.length >= MAX_DOCUMENTS_PER_ORG ? `Limite de ${MAX_DOCUMENTS_PER_ORG} documentos atingido — apague um documento existente antes de adicionar outro` : undefined}
          className="flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white"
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
          <div className={fieldCls}>
            <textarea
              value={content}
              onChange={(e) => handleContentChange(e.target.value)}
              placeholder="Cole o texto do documento aqui…"
              rows={8}
              disabled={!!file}
              className="w-full px-3 py-2 text-sm rounded-lg border disabled:bg-slate-50 disabled:text-slate-400"
            />
            <p className={`text-[11px] mt-1 self-end ${content.length > MAX_TEXT_LENGTH ? 'text-red-600' : 'text-slate-400'}`}>
              {content.length.toLocaleString('pt-BR')}/{MAX_TEXT_LENGTH.toLocaleString('pt-BR')} caracteres
            </p>
          </div>

          <div className={fieldCls}>
            <label className={labelCls}>Ou envie um arquivo (PDF, TXT ou MD, até 5MB)</label>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.txt,.md"
              onChange={handleFileSelect}
              disabled={!!content}
              className="text-xs disabled:opacity-50"
            />
            {file && <p className="text-[11px] text-slate-500 mt-1">{file.name} ({(file.size / 1024).toFixed(0)} KB)</p>}
          </div>

          <div className={fieldCls}>
            <label className={labelCls}>Provedor de embeddings</label>
            {lockedProvider ? (
              <>
                <div className="text-xs px-3 py-2 rounded-lg border bg-slate-50 text-slate-600">
                  {EMBEDDING_PROVIDERS.find((p) => p.key === lockedProvider)?.label ?? lockedProvider}
                </div>
                <p className="text-[10px] text-amber-600 mt-1">
                  Esta organização já tem documentos usando este provider. Apague todos pra trocar.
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
            <div className={fieldCls}>
              <label className={labelCls}>Credencial</label>
              {credentials.length > 0 ? (
                <CustomSelect
                  value={credentialId}
                  onValueChange={setCredentialId}
                  options={credentials.map((c) => ({ value: c.id, label: c.name }))}
                  placeholder="Selecionar credencial…"
                  size="sm"
                />
              ) : (
                <p className="text-xs text-slate-400 bg-slate-50 rounded-lg px-3 py-2">
                  Nenhuma credencial cadastrada para este provedor.
                </p>
              )}

              {!showAddCred && (
                <button
                  type="button"
                  onClick={() => setShowAddCred(true)}
                  className="mt-1.5 text-xs text-blue-600 hover:text-blue-800 self-start"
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
                      className="flex-1 text-xs bg-blue-600 text-white rounded-lg py-1.5 hover:bg-blue-700 disabled:opacity-50 transition-colors"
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
          )}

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
            <div className="flex items-center gap-2">
              {doc.storage_path && (
                <button
                  onClick={() => handleDownload(doc.storage_path!)}
                  className="text-slate-400 hover:text-slate-600"
                  aria-label="Baixar arquivo original"
                  title="Baixar arquivo original"
                >
                  <Download size={16} />
                </button>
              )}
              <button
                onClick={() => confirm({
                  title: `Apagar "${doc.title}"?`,
                  description: `O documento e os ${doc.chunk_count} pedaços indexados (embeddings pagos) serão excluídos permanentemente, junto com o arquivo original no armazenamento. Essa ação não pode ser desfeita.`,
                  confirmLabel: 'Apagar documento',
                  variant: 'destructive',
                  onConfirm: () => handleDelete(doc.id, doc.storage_path),
                })}
                className="text-red-500 hover:text-red-600"
                aria-label="Apagar documento"
              >
                <Trash size={16} />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
