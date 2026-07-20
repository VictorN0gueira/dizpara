import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { chunkText } from './chunk.ts'
import { embedTexts, getEmbeddingDimension, checkProviderLock, type EmbeddingProvider } from '../_shared/embeddings.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

const ALLOWED_ORIGINS = ['https://dizpara.com', 'https://www.dizpara.com', 'http://localhost:5173']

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

    let body: { title?: unknown; content?: unknown; credential_id?: unknown }
    try {
      body = await req.json()
    } catch {
      return json({ error: 'Payload JSON inválido' }, 400, origin)
    }

    const title = typeof body.title === 'string' ? body.title.trim() : ''
    const content = typeof body.content === 'string' ? body.content.trim() : ''
    const credentialId = typeof body.credential_id === 'string' ? body.credential_id : ''
    if (!title || !content || !credentialId) {
      return json({ error: 'title, content e credential_id são obrigatórios' }, 400, origin)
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

    const { data: apiKey } = await supabase.rpc('get_ai_agent_key', {
      p_credential_id: credentialId,
      p_org_id: orgId,
    })
    if (!apiKey) return json({ error: 'Não foi possível obter a chave da credencial' }, 400, origin)

    const chunks = chunkText(content)
    if (chunks.length === 0) return json({ error: 'Conteúdo vazio após processamento' }, 400, origin)

    const embeddings = await embedTexts(provider, apiKey as string, chunks)

    const { data: doc, error: docErr } = await supabase
      .from('knowledge_base_documents')
      .insert({
        org_id: orgId,
        created_by: user.id,
        title,
        content,
        embedding_provider: provider,
        embedding_dimension: getEmbeddingDimension(provider),
      })
      .select('id')
      .single()
    if (docErr || !doc) {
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
      console.error('[knowledge-base-ingest] chunks insert error:', chunksErr.message)
      return json({ error: 'Erro ao salvar os pedaços do documento' }, 500, origin)
    }

    return json({ document_id: doc.id, chunks_created: chunks.length }, 201, origin)
  } catch (err) {
    console.error('[knowledge-base-ingest] unexpected error:', err)
    return json({ error: 'Erro ao processar documento' }, 500, origin)
  }
})
