import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { logError } from '../_shared/log-error.ts'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'

// ── Constantes ────────────────────────────────────────────────────────────────

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY     = Deno.env.get('SUPABASE_ANON_KEY')!

const ALLOWED_ORIGINS = ['https://dizpara.com', 'https://www.dizpara.com', 'http://localhost:5173']

const VALID_PROVIDERS = new Set(['anthropic', 'openai', 'gemini', 'groq', 'openrouter', 'deepseek', 'grok'])

// ── CORS ──────────────────────────────────────────────────────────────────────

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

// ── Handler ───────────────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin')

  // Preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(origin) })
  }

  if (req.method !== 'POST') {
    return json({ error: 'Método não permitido' }, 405, origin)
  }

  // ── 1. Verificar autorização ───────────────────────────────────────────────
  const authHeader = req.headers.get('Authorization')
  if (!authHeader) {
    return json({ error: 'Não autorizado' }, 401, origin)
  }

  // ── 2. Criar clientes Supabase ─────────────────────────────────────────────
  // Service client: service_role para operações privilegiadas (vault, insert)
  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

  // Anon client com JWT do usuário: valida o token via auth.getUser()
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const anonClient = createClient(SUPABASE_URL, ANON_KEY)

  const { data: { user }, error: authErr } = await anonClient.auth.getUser(jwt)
  if (authErr || !user) {
    return json({ error: 'Token inválido' }, 401, origin)
  }

  // ── 3. Derivar org_id e role do banco — NUNCA do payload ──────────────────
  const { data: profile, error: profileErr } = await supabase
    .from('profiles')
    .select('org_id, role')
    .eq('id', user.id)
    .single()

  if (profileErr || !profile) {
    return json({ error: 'Perfil não encontrado' }, 404, origin)
  }

  if (!['owner', 'admin'].includes(profile.role)) {
    return json({ error: 'Apenas owner ou admin podem salvar credenciais' }, 403, origin)
  }

  const orgId: string = profile.org_id

  // Pagamento em dia (2026-10-04): salvar credencial de IA grava segredo no Vault e habilita o
  // uso de provedores externos; sem pagamento a org não configura integração nova.
  const subGuard = await requireActiveSubscription(supabase, orgId)
  if (subGuard) return subGuard

  // ── 4. Ler e validar payload ───────────────────────────────────────────────
  let body: { provider?: unknown; name?: unknown; api_key?: unknown }
  try {
    body = await req.json()
  } catch (e) {
    await logError(supabase, { functionName: 'save-ai-credential', error: e, orgId })
    return json({ error: 'Payload JSON inválido' }, 400, origin)
  }

  const provider = typeof body.provider === 'string' ? body.provider.trim().toLowerCase() : ''
  const name     = typeof body.name    === 'string' ? body.name.trim()                   : ''
  const apiKey   = typeof body.api_key  === 'string' ? body.api_key                       : ''

  if (!VALID_PROVIDERS.has(provider)) {
    return json({
      error: `Provider inválido. Use um de: ${[...VALID_PROVIDERS].join(', ')}`,
    }, 400, origin)
  }

  if (!name || name.length > 80) {
    return json({ error: 'O campo "name" deve ter entre 1 e 80 caracteres' }, 400, origin)
  }

  if (apiKey.length < 10) {
    return json({ error: 'O campo "api_key" deve ter pelo menos 10 caracteres' }, 400, origin)
  }

  // ── 5. Armazenar a API key no Vault via wrapper público ──────────────────
  // O schema 'vault' não é exposto pelo PostgREST, então usamos a função
  // SECURITY DEFINER create_ai_vault_secret() no schema public (migration 233).
  const vaultSecretName = `ai_${provider}_${orgId}_${Date.now()}`

  const { data: vaultSecretId, error: vaultErr } = await supabase
    .rpc('create_ai_vault_secret', {
      p_secret:      apiKey,
      p_name:        vaultSecretName,
      p_description: `AI credential: ${provider} — org ${orgId}`,
    })

  if (vaultErr || !vaultSecretId) {
    console.error('[save-ai-credential] vault error:', vaultErr?.message)
    return json({ error: 'Erro ao armazenar credencial' }, 500, origin)
  }

  // ── 6. Inserir metadados na tabela ai_agent_credentials ───────────────────
  // A API key nunca é salva aqui — vault_secret_id armazena o UUID do secret no Vault
  const { data: cred, error: insertErr } = await supabase
    .from('ai_agent_credentials')
    .insert({
      org_id:          orgId,
      created_by:      user.id,
      provider,
      name,
      vault_secret_id: vaultSecretId,
    })
    .select('id')
    .single()

  if (insertErr || !cred) {
    // Tentar reverter o secret do Vault em best-effort para não deixar órfão.
    // NAO encadear .catch() no builder do .rpc() — esta versao do SDK nao
    // implementa .catch() nele, o que lançaria por cima do erro original.
    const { error: rollbackErr } = await supabase
      .rpc('delete_ai_vault_secret', { p_secret_id: vaultSecretId })
    if (rollbackErr) console.warn('[save-ai-credential] rollback do vault falhou:', rollbackErr)

    console.error('[save-ai-credential] insert error:', insertErr?.message)
    return json({ error: 'Erro ao salvar credencial' }, 500, origin)
  }

  // ── 7. Retornar o id da credencial criada ──────────────────────────────────
  return json({ id: cred.id }, 201, origin)
})
