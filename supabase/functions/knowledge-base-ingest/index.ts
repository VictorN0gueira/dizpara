import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { chunkText } from './chunk.ts'
import { extractFileExtension, extractTextFromFile } from './extractText.ts'
import { embedTexts, getEmbeddingDimension, checkProviderLock, type EmbeddingProvider } from '../_shared/embeddings.ts'
import { logError } from '../_shared/log-error.ts'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

// Wrapper não genérico: `ReturnType<typeof createClient>` diretamente perde a
// inferência concreta dos generics (Database/Schema colapsam para `never`),
// então capturamos o tipo através desta função concreta.
function createServiceClient() {
  return createClient(SUPABASE_URL, SERVICE_KEY)
}
type SupabaseServiceClient = ReturnType<typeof createServiceClient>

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

  let storagePath = ''
  let fileName = ''
  let supabase: SupabaseServiceClient | null = null

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Não autorizado' }, 401, origin)

    supabase = createServiceClient()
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

    // Pagamento em dia (2026-10-04): ingestão gasta embeddings e storage; sem a guarda uma org
    // cancelada/inadimplente seguia usando o recurso (só havia o teto fixo de documentos).
    const subGuard = await requireActiveSubscription(supabase, orgId)
    if (subGuard) return subGuard

    let body: { title?: unknown; content?: unknown; storage_path?: unknown; file_name?: unknown; credential_id?: unknown }
    try {
      body = await req.json()
    } catch (e) {
      await logError(supabase, { functionName: 'knowledge-base-ingest', error: e, orgId })
      return json({ error: 'Payload JSON inválido' }, 400, origin)
    }

    const title = typeof body.title === 'string' ? body.title.trim() : ''
    const content = typeof body.content === 'string' ? body.content.trim() : ''
    storagePath = typeof body.storage_path === 'string' ? body.storage_path.trim() : ''
    fileName = typeof body.file_name === 'string' ? body.file_name.trim() : ''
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
    if (storagePath && !storagePath.startsWith(`${orgId}/`)) {
      return json({ error: 'Caminho de arquivo inválido' }, 403, origin)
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
        await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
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
        await logError(supabase, { functionName: 'knowledge-base-ingest', error: err, orgId })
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
      ;({ embeddings } = await embedTexts(provider, apiKey as string, chunks))
    } catch (err) {
      if (storagePath) await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
      await logError(supabase, { functionName: 'knowledge-base-ingest', error: err, orgId })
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
    if (storagePath && supabase) {
      try {
        await supabase.storage.from(KB_FILES_BUCKET).remove([storagePath])
      } catch {
        // best-effort cleanup, ignore secondary failure
      }
    }
    await logError(supabase, { functionName: 'knowledge-base-ingest', error: err })
    console.error('[knowledge-base-ingest] unexpected error:', err)
    return json({ error: 'Erro ao processar documento' }, 500, origin)
  }
})
