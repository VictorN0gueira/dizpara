# Base de Conhecimento — Upload de Arquivos + Limites Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Base de Conhecimento passa a aceitar upload de arquivos (`.pdf`/`.txt`/`.md`) além de colar texto, com limites de tamanho de texto (50.000 caracteres), tamanho de arquivo (5MB) e quantidade de documentos por organização (20).

**Architecture:** Bucket privado no Supabase Storage guarda o arquivo original; `knowledge-base-ingest` baixa o arquivo, extrai o texto (`unpdf` para PDF, decodificação direta para txt/md) e segue o mesmo pipeline de chunking/embeddings já existente pro texto colado. Frontend adiciona um seletor de arquivo mutuamente exclusivo com o textarea existente.

**Tech Stack:** PostgreSQL + Supabase Storage (migration), Deno (Edge Function, `npm:unpdf`), React + TypeScript (frontend), Playwright (teste funcional real pós-deploy).

## Global Constraints

- Limite de texto (colado OU extraído do arquivo): 50.000 caracteres — sempre validado no servidor, nunca só no cliente.
- Limite de arquivo: 5MB — validado no cliente (rejeita antes de subir) E no servidor (confere o tamanho real do blob baixado).
- Limite de documentos por organização: 20 (colados + enviados, somados) — checado ANTES de qualquer chamada cara (Storage, embeddings).
- Bucket `knowledge-base-files` é **privado** (`public = false`) — nenhum arquivo acessível por URL pública; download só via signed URL de 60s.
- Se a ingestão falhar em qualquer etapa depois do upload do arquivo, o arquivo órfão é removido do Storage antes de retornar o erro.
- Zero mudança de comportamento no caminho de colar texto além da nova checagem de limite de 50.000 caracteres (que hoje não existe).

---

### Task 1: Migration — bucket privado + colunas novas

**Files:**
- Create: `supabase/migrations/260_knowledge_base_file_upload.sql`

**Interfaces:**
- Produces: `knowledge_base_documents.storage_path`/`file_name` — consumidos pela Task 3 (backend) e Task 4 (frontend). Bucket `knowledge-base-files` com policies de SELECT/INSERT/DELETE por org — consumido pela Task 3 (via `service_role`, bypassa RLS) e Task 4 (via cliente autenticado, respeitando RLS).

- [ ] **Step 1: Escrever a migration**

Crie `supabase/migrations/260_knowledge_base_file_upload.sql`:

```sql
-- Migration 260: upload de arquivos na Base de Conhecimento
-- Bucket privado + colunas novas em knowledge_base_documents pra guardar o
-- arquivo original (PDF/txt/md) ao lado do texto extraido/colado.

ALTER TABLE public.knowledge_base_documents
  ADD COLUMN IF NOT EXISTS storage_path text,
  ADD COLUMN IF NOT EXISTS file_name text;

INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('knowledge-base-files', 'knowledge-base-files', false, 5242880)
ON CONFLICT (id) DO UPDATE SET
  public          = false,
  file_size_limit = 5242880;

DROP POLICY IF EXISTS "knowledge-base-files-select" ON storage.objects;
DROP POLICY IF EXISTS "knowledge-base-files-insert" ON storage.objects;
DROP POLICY IF EXISTS "knowledge-base-files-delete" ON storage.objects;

-- SELECT: usuario so pode ler/gerar signed URL de arquivos da propria org.
-- Pasta estruturada como: {org_id}/{uuid}-{nome-original}
CREATE POLICY "knowledge-base-files-select"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'knowledge-base-files'
    AND (storage.foldername(name))[1] = (public.my_org_id())::text
  );

-- INSERT: usuario so pode enviar arquivo na pasta da propria org
CREATE POLICY "knowledge-base-files-insert"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'knowledge-base-files'
    AND (storage.foldername(name))[1] = (public.my_org_id())::text
  );

-- DELETE: usuario so pode apagar arquivo da propria org (frontend remove ao
-- apagar o documento; a Edge Function usa service_role pra limpar arquivo
-- orfao, o que ja bypassa RLS e nao depende desta policy)
CREATE POLICY "knowledge-base-files-delete"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'knowledge-base-files'
    AND (storage.foldername(name))[1] = (public.my_org_id())::text
  );
```

- [ ] **Step 2: Confirmar contra o estado real do banco**

Compare com `supabase/migrations/017_security_fixes.sql:43-67` (mesma sintaxe exata de `storage.foldername`/`my_org_id()` já usada pro bucket `campaign-media`) e com `supabase/migrations/258_knowledge_base_multi_provider.sql` (confirme que `storage_path`/`file_name` não colidem com nenhuma coluna já existente em `knowledge_base_documents`).

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/260_knowledge_base_file_upload.sql
git commit -m "feat(db): bucket privado e colunas de arquivo na Base de Conhecimento"
```

---

### Task 2: `extractText.ts` — extração de texto por tipo de arquivo

**Files:**
- Create: `supabase/functions/knowledge-base-ingest/extractText.ts`
- Create: `supabase/functions/knowledge-base-ingest/extractText.test.ts`

**Interfaces:**
- Produces: `extractFileExtension(fileName: string): string`, `extractTextFromFile(bytes: Uint8Array, extension: string): Promise<string>` — consumidos pela Task 3 (`index.ts`).

- [ ] **Step 1: Escrever os testes (RED)**

Crie `supabase/functions/knowledge-base-ingest/extractText.test.ts`:

```ts
import { assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { extractFileExtension, extractTextFromFile } from './extractText.ts'

Deno.test('extractFileExtension - extrai extensão em minúsculas', () => {
  assertEquals(extractFileExtension('manual.PDF'), 'pdf')
  assertEquals(extractFileExtension('faq.txt'), 'txt')
  assertEquals(extractFileExtension('README.md'), 'md')
})

Deno.test('extractFileExtension - sem extensão retorna string vazia', () => {
  assertEquals(extractFileExtension('semextensao'), '')
})

Deno.test('extractTextFromFile - .txt decodifica UTF-8 direto', async () => {
  const bytes = new TextEncoder().encode('Olá, mundo!')
  const text = await extractTextFromFile(bytes, 'txt')
  assertEquals(text, 'Olá, mundo!')
})

Deno.test('extractTextFromFile - .md decodifica UTF-8 direto', async () => {
  const bytes = new TextEncoder().encode('# Título\n\nConteúdo.')
  const text = await extractTextFromFile(bytes, 'md')
  assertEquals(text, '# Título\n\nConteúdo.')
})

Deno.test('extractTextFromFile - extensão desconhecida lança erro', async () => {
  await assertRejects(
    () => extractTextFromFile(new Uint8Array(), 'docx'),
    Error,
    'Tipo de arquivo não suportado: .docx',
  )
})
```

Nota: a extração real de `.pdf` (via `unpdf`) não é testável por unidade sem uma rede real/um binário PDF real — mesma limitação já aceita neste projeto pras chamadas de embeddings. É verificada de verdade na Task 6 (teste funcional com PDF real pós-deploy).

- [ ] **Step 2: Rodar e confirmar falha**

Run: `deno test supabase/functions/knowledge-base-ingest/extractText.test.ts`
Expected: FAIL — `extractText.ts` não existe.

- [ ] **Step 3: Implementar `extractText.ts`**

Crie `supabase/functions/knowledge-base-ingest/extractText.ts`:

```ts
import { extractText, getDocumentProxy } from 'npm:unpdf'

export function extractFileExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.')
  if (idx === -1) return ''
  return fileName.slice(idx + 1).toLowerCase()
}

export async function extractTextFromFile(bytes: Uint8Array, extension: string): Promise<string> {
  if (extension === 'txt' || extension === 'md') {
    return new TextDecoder('utf-8').decode(bytes)
  }
  if (extension === 'pdf') {
    const pdf = await getDocumentProxy(bytes)
    const { text } = await extractText(pdf, { mergePages: true })
    return text
  }
  throw new Error(`Tipo de arquivo não suportado: .${extension}`)
}
```

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `deno test supabase/functions/knowledge-base-ingest/extractText.test.ts`
Expected: `ok | 5 passed | 0 failed`

- [ ] **Step 5: Verificar tipos**

Run: `deno check supabase/functions/knowledge-base-ingest/extractText.ts`
Expected: sem erros (confirma que `npm:unpdf` resolve corretamente nesta runtime — o mesmo padrão `npm:` já é usado em produção por `flow-processor/index.ts` e outras 6 Edge Functions com `npm:nodemailer`).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/knowledge-base-ingest/extractText.ts supabase/functions/knowledge-base-ingest/extractText.test.ts
git commit -m "feat(kb): extracao de texto de PDF/txt/md via unpdf"
```

---

### Task 3: `knowledge-base-ingest/index.ts` — aceitar arquivo + limites

**Files:**
- Modify: `supabase/functions/knowledge-base-ingest/index.ts`

**Interfaces:**
- Consumes: `extractFileExtension`, `extractTextFromFile` (Task 2).
- Produces: nenhuma interface nova consumida por outra tarefa — o contrato HTTP novo (`storage_path`/`file_name` no payload, resposta inalterada) é consumido pela Task 4 (frontend).

- [ ] **Step 1: Substituir o conteúdo completo do arquivo**

Substitua `supabase/functions/knowledge-base-ingest/index.ts` por:

```ts
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { chunkText } from './chunk.ts'
import { extractFileExtension, extractTextFromFile } from './extractText.ts'
import { embedTexts, getEmbeddingDimension, checkProviderLock, type EmbeddingProvider } from '../_shared/embeddings.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

const ALLOWED_ORIGINS = ['https://dizpara.com', 'https://www.dizpara.com', 'http://localhost:5173']
const MAX_DOCUMENTS_PER_ORG = 20
const MAX_TEXT_LENGTH = 50000
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024
const KB_FILES_BUCKET = 'knowledge-base-files'
const SUPPORTED_FILE_EXTENSIONS = ['pdf', 'txt', 'md']

function corsHeaders(origin: string | null): Record<string, string> {
  const allowed = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Vary': 'Origin',
  }
}

function json(body: unknown, status: number, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('Origin')

  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(origin) })
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405, origin)

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Não autorizado' }, 401, origin)

    const supabase = createClient(SUPABASE_URL, SERVICE_KEY)
    const jwt = authHeader.replace(/^Bearer\s+/i, '')
    const anonClient = createClient(SUPABASE_URL, ANON_KEY)

    const { data: { user }, error: authErr } = await anonClient.auth.getUser(jwt)
    if (authErr || !user) return json({ error: 'Token inválido' }, 401, origin)

    const { data: profile, error: profileErr } = await supabase
      .from('profiles')
      .select('org_id, role')
      .eq('id', user.id)
      .single()
    if (profileErr || !profile) return json({ error: 'Perfil não encontrado' }, 404, origin)
    if (!['owner', 'admin'].includes(profile.role)) {
      return json({ error: 'Apenas owner ou admin podem gerenciar a base de conhecimento' }, 403, origin)
    }
    const orgId: string = profile.org_id

    let body: { title?: unknown; content?: unknown; storage_path?: unknown; file_name?: unknown; credential_id?: unknown }
    try {
      body = await req.json()
    } catch {
      return json({ error: 'Payload JSON inválido' }, 400, origin)
    }

    const title = typeof body.title === 'string' ? body.title.trim() : ''
    const content = typeof body.content === 'string' ? body.content.trim() : ''
    const storagePath = typeof body.storage_path === 'string' ? body.storage_path.trim() : ''
    const fileName = typeof body.file_name === 'string' ? body.file_name.trim() : ''
    const credentialId = typeof body.credential_id === 'string' ? body.credential_id : ''

    if (!title || !credentialId) {
      return json({ error: 'title e credential_id são obrigatórios' }, 400, origin)
    }
    if (!content && !storagePath) {
      return json({ error: 'Envie content (texto colado) ou storage_path (arquivo enviado)' }, 400, origin)
    }
    if (content && storagePath) {
      return json({ error: 'Envie apenas um: content OU storage_path, não os dois' }, 400, origin)
    }
    if (storagePath && !fileName) {
      return json({ error: 'file_name é obrigatório quando storage_path é informado' }, 400, origin)
    }

    // Limite de documentos por org — antes de qualquer chamada cara (Storage/embeddings)
    const { count: docCount } = await supabase
      .from('knowledge_base_documents')
      .select('id', { count: 'exact', head: true })
      .eq('org_id', orgId)
    if ((docCount ?? 0) >= MAX_DOCUMENTS_PER_ORG) {
      return json(
        { error: `Limite de ${MAX_DOCUMENTS_PER_ORG} documentos por organização atingido. Apague um documento existente antes de adicionar outro.` },
        400,
        origin,
      )
    }

    // Valida que a credencial pertence a esta org e é de um provider com suporte a embeddings
    const { data: credential } = await supabase
      .from('ai_agent_credentials')
      .select('id, provider')
      .eq('id', credentialId)
      .eq('org_id', orgId)
      .single()
    if (!credential) return json({ error: 'Credencial não encontrada para esta organização' }, 404, origin)
    const EMBEDDING_PROVIDERS = new Set(['openai', 'gemini', 'groq', 'openrouter', 'deepseek'])
    if (!EMBEDDING_PROVIDERS.has(credential.provider)) {
      return json({ error: 'Este provider não suporta embeddings. Use OpenAI, Gemini, Groq, OpenRouter ou DeepSeek.' }, 400, origin)
    }
    const provider = credential.provider as EmbeddingProvider

    // Trava a organização num único provider por vez (embeddings de dimensões
    // diferentes não são comparáveis entre si).
    const { data: existingDocs } = await supabase
      .from('knowledge_base_documents')
      .select('embedding_provider')
      .eq('org_id', orgId)
      .limit(1)
    const existingProvider = existingDocs && existingDocs.length > 0 ? existingDocs[0].embedding_provider : null
    const lockCheck = checkProviderLock(existingProvider, provider)
    if (!lockCheck.allowed) return json({ error: lockCheck.message }, 400, origin)

    let finalContent: string
    if (storagePath) {
      const extension = extractFileExtension(fileName)
      if (!SUPPORTED_FILE_EXTENSIONS.includes(extension)) {
        await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
        return json({ error: `Tipo de arquivo não suportado: .${extension}. Use PDF, TXT ou MD.` }, 400, origin)
      }

      const { data: fileBlob, error: downloadErr } = await supabase.storage.from(KB_FILES_BUCKET).download(storagePath)
      if (downloadErr || !fileBlob) {
        console.error('[knowledge-base-ingest] storage download error:', downloadErr?.message)
        return json({ error: 'Erro ao baixar o arquivo enviado' }, 500, origin)
      }
      if (fileBlob.size > MAX_FILE_SIZE_BYTES) {
        await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
        return json({ error: 'Arquivo excede o limite de 5MB' }, 400, origin)
      }

      const bytes = new Uint8Array(await fileBlob.arrayBuffer())
      try {
        finalContent = (await extractTextFromFile(bytes, extension)).trim()
      } catch (err) {
        await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
        const msg = err instanceof Error ? err.message : String(err)
        console.error('[knowledge-base-ingest] extraction error:', msg)
        return json({ error: 'Erro ao extrair texto do arquivo enviado' }, 400, origin)
      }
    } else {
      finalContent = content
    }

    if (!finalContent) {
      if (storagePath) await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
      return json({ error: 'Conteúdo vazio' }, 400, origin)
    }
    if (finalContent.length > MAX_TEXT_LENGTH) {
      if (storagePath) await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
      return json({ error: `Texto excede o limite de ${MAX_TEXT_LENGTH} caracteres (tem ${finalContent.length}).` }, 400, origin)
    }

    const { data: apiKey } = await supabase.rpc('get_ai_agent_key', {
      p_credential_id: credentialId,
      p_org_id: orgId,
    })
    if (!apiKey) {
      if (storagePath) await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
      return json({ error: 'Não foi possível obter a chave da credencial' }, 400, origin)
    }

    const chunks = chunkText(finalContent)
    if (chunks.length === 0) {
      if (storagePath) await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
      return json({ error: 'Conteúdo vazio após processamento' }, 400, origin)
    }

    let embeddings: number[][]
    try {
      embeddings = await embedTexts(provider, apiKey as string, chunks)
    } catch (err) {
      if (storagePath) await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[knowledge-base-ingest] embeddings error:', msg)
      return json({ error: 'Erro ao gerar embeddings do documento' }, 502, origin)
    }

    const { data: doc, error: docErr } = await supabase
      .from('knowledge_base_documents')
      .insert({
        org_id: orgId,
        created_by: user.id,
        title,
        content: finalContent,
        embedding_provider: provider,
        embedding_dimension: getEmbeddingDimension(provider),
        storage_path: storagePath || null,
        file_name: storagePath ? fileName : null,
      })
      .select('id')
      .single()
    if (docErr || !doc) {
      if (storagePath) await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
      console.error('[knowledge-base-ingest] document insert error:', docErr?.message)
      return json({ error: 'Erro ao salvar o documento' }, 500, origin)
    }

    const chunkRows = chunks.map((chunk_text, i) => ({
      document_id: doc.id,
      org_id: orgId,
      chunk_index: i,
      chunk_text,
      embedding: embeddings[i],
    }))
    const { error: chunksErr } = await supabase.from('knowledge_base_chunks').insert(chunkRows)
    if (chunksErr) {
      const { error: rollbackErr } = await supabase.from('knowledge_base_documents').delete().eq('id', doc.id)
      if (rollbackErr) console.warn('[knowledge-base-ingest] rollback do documento falhou:', rollbackErr)
      if (storagePath) await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
      console.error('[knowledge-base-ingest] chunks insert error:', chunksErr.message)
      return json({ error: 'Erro ao salvar os pedaços do documento' }, 500, origin)
    }

    return json({ document_id: doc.id, chunks_created: chunks.length }, 201, origin)
  } catch (err) {
    console.error('[knowledge-base-ingest] unexpected error:', err)
    return json({ error: 'Erro ao processar documento' }, 500, origin)
  }
})
```

- [ ] **Step 2: Verificar tipos e rodar testes existentes**

Run: `deno check supabase/functions/knowledge-base-ingest/index.ts`
Expected: sem erros novos (compare a contagem de erros pré-existentes antes/depois via `git stash`/`git stash pop` se houver algum — este projeto tolera uma classe conhecida de erros de tipo `never` vindos do cliente Supabase sem generics, documentada no ledger `.superpowers/sdd/progress.md`; qualquer erro novo deve ser da mesma classe, não uma categoria nova).

Run: `deno test supabase/functions/knowledge-base-ingest/chunk.test.ts supabase/functions/knowledge-base-ingest/extractText.test.ts`
Expected: `chunk.test.ts` continua passando 100% sem nenhuma mudança (esse arquivo não foi tocado); `extractText.test.ts` com 5/5.

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/knowledge-base-ingest/index.ts
git commit -m "feat(kb): aceitar upload de arquivo com limites de tamanho e quantidade"
```

---

### Task 4: Frontend — seletor de arquivo, limites, download e limpeza

**Files:**
- Modify: `src/components/features/settings/KnowledgeBaseSection.tsx`

**Interfaces:**
- Consumes: contrato HTTP novo de `knowledge-base-ingest` (Task 3) — `{ title, storage_path?, file_name?, content?, credential_id }`.
- Produces: nenhuma interface consumida por outra tarefa.

- [ ] **Step 1: Substituir o conteúdo completo do arquivo**

Substitua `src/components/features/settings/KnowledgeBaseSection.tsx` por:

```tsx
import { useState, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Trash, Plus, Eye, EyeSlash, Lock, Download } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabase'
import { useOrg } from '@/contexts/OrgContext'
import { CustomSelect } from '@/components/ui/custom-select'

const inputCls =
  'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300'
const labelCls = 'block text-xs font-medium text-slate-600 mb-1'
const fieldCls = 'flex flex-col'

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string
const KB_FILES_BUCKET = 'knowledge-base-files'
const MAX_TEXT_LENGTH = 50000
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024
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
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const token = sessionData.session?.access_token
      if (!token) {
        toast.error('Sessão expirada. Faça login novamente.')
        return
      }

      let storagePath: string | undefined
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
      await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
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
    window.open(data.signedUrl, '_blank')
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
                onClick={() => handleDelete(doc.id, doc.storage_path)}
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
```

- [ ] **Step 2: Rodar build+testes**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: tudo verde (mesma suíte de testes reais já existente, sem regressões).

- [ ] **Step 3: Commit**

```bash
git add src/components/features/settings/KnowledgeBaseSection.tsx
git commit -m "feat(fluxos-plus): upload de arquivo, contador de limite e download na Base de Conhecimento"
```

---

### Task 5: Deploy manual guiado

**Files:** nenhum (tarefa operacional).

- [ ] **Step 1: Migration**

Copiar `supabase/migrations/260_knowledge_base_file_upload.sql` pro servidor via SFTP, rodar via `docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres < arquivo.sql`, confirmar sem erros. Rodar `\d public.knowledge_base_documents` pra confirmar `storage_path`/`file_name`, e `SELECT * FROM storage.buckets WHERE id = 'knowledge-base-files';` pra confirmar `public = false` e `file_size_limit = 5242880`.

- [ ] **Step 2: Deploy da Edge Function**

Copiar `knowledge-base-ingest/{index.ts,extractText.ts}` pro servidor via SFTP, reiniciar o container `functions`, confirmar `running`, grep nos logs por erros de import (especial atenção a qualquer erro relacionado a `npm:unpdf` — se aparecer, é a primeira vez que esse pacote específico roda nesta runtime).

- [ ] **Step 3: Smoke test de boot**

`curl -s -i -X POST https://supabase.vnone.com.br/functions/v1/knowledge-base-ingest` (sem JWT) — esperado `401 Unauthorized`, confirmando que o módulo (incluindo o novo import de `unpdf`) bootou sem crash.

- [ ] **Step 4: Deploy do frontend**

`git push origin main`, "Implantar" no `dizpara-front` do Easypanel, confirmar `Success` no log e `https://dizpara.com/` respondendo 200.

- [ ] **Step 5: Atualizar o ledger**

Registrar em `.superpowers/sdd/progress.md` a conclusão do deploy desta feature.

---

### Task 6: Teste funcional real pós-deploy (via Playwright, contra produção)

**Files:** nenhum (tarefa de verificação manual/guiada pelo controller — NÃO dispatchar como subagent, já que requer as ferramentas de browser do Playwright MCP que só a sessão principal tem acesso).

Credenciais de teste já disponíveis neste repositório em `Acessos/DizPara` (conta USER: `contato@vnone.com.br`). Domínio: `https://dizpara.com/`.

- [ ] **Step 1: Preparar 2 arquivos de teste**

No scratchpad da sessão, criar um `.txt` pequeno com um fato verificável e específico (ex.: "O código de referência secreto deste teste é ZEBRA-42.") e obter/gerar um PDF real pequeno de teste (pode ser um PDF simples gerado localmente, ou um PDF público de teste conhecido, baixado — desde que seja um PDF de texto real, não escaneado). Ambos devem caber nos limites (bem abaixo de 5MB e 50.000 caracteres).

- [ ] **Step 2: Login e navegação**

Via Playwright: navegar para `https://dizpara.com/`, fazer login com a conta USER, ir para Configurações > Base de Conhecimento.

- [ ] **Step 3: Cadastrar credencial de embeddings (se necessário)**

Se não houver credencial de um provider com suporte a embeddings já cadastrada, cadastrar uma (usar uma chave de API real de teste — confirmar com o usuário qual chave usar antes de gastar créditos reais, se necessário).

- [ ] **Step 4: Upload do .txt de teste**

Preencher título, selecionar o `.txt` de teste (confirmar que o textarea fica desabilitado), salvar, confirmar toast de sucesso com N pedaços indexados, confirmar que o documento aparece na lista.

- [ ] **Step 5: Upload do PDF de teste**

Repetir com o PDF de teste. Confirmar que a extração funciona (documento aparece com pedaços indexados, sem erro de `unpdf`).

- [ ] **Step 6: Testar o download do arquivo original**

Clicar no botão de download em um dos 2 documentos enviados por arquivo, confirmar que abre/baixa o arquivo original correto.

- [ ] **Step 7: Testar rejeição por limite**

Tentar colar um texto acima de 50.000 caracteres (ex.: repetir uma frase até passar do limite) e confirmar que a UI bloqueia com mensagem clara antes mesmo de enviar (contador vermelho) e que o servidor também rejeitaria se o client-side fosse contornado (opcional: confirmar via uma chamada direta à Edge Function com um payload de texto grande, se o tempo permitir).

- [ ] **Step 8: Limpar os documentos de teste**

Apagar os 2 documentos de teste criados nesta tarefa (usando o botão de apagar da própria UI), confirmar que desaparecem da lista — não deixar lixo de teste na conta real do usuário.

- [ ] **Step 9: Reportar o resultado**

Relatar ao usuário, em português, o resultado de cada etapa (sucesso/falha) — se algo falhar, corrigir e repetir antes de considerar a tarefa concluída.
