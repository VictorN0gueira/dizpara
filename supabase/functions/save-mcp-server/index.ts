import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { validateAuthFields, buildVaultSecretValue, type AuthFields } from './authValidation.ts'
import { isPublicHttpUrl } from '../_shared/evolution.ts'
import { logError } from '../_shared/log-error.ts'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'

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
  const origin = req.headers.get('origin')

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(origin) })
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405, origin)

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
    return json({ error: 'Apenas owner ou admin podem cadastrar servidores MCP' }, 403, origin)
  }
  const orgId: string = profile.org_id

  // Pagamento em dia (2026-10-04): cadastrar servidor MCP grava segredo no Vault e depois é chamado
  // pelos fluxos; sem pagamento a org não configura integração nova.
  const subGuard = await requireActiveSubscription(supabase, orgId)
  if (subGuard) return subGuard

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch (e) {
    await logError(supabase, { functionName: 'save-mcp-server', error: e, orgId: orgId })
    return json({ error: 'Payload JSON inválido' }, 400, origin)
  }

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const url = typeof body.url === 'string' ? body.url.trim() : ''
  const authType = typeof body.auth_type === 'string' ? body.auth_type : 'none'

  if (!name || name.length > 80) {
    return json({ error: 'O campo "name" deve ter entre 1 e 80 caracteres' }, 400, origin)
  }
  if (!url) {
    return json({ error: 'O campo "url" é obrigatório' }, 400, origin)
  }
  // Fase 7.2 da auditoria: validava só o protocolo, sem denylist de host/IP
  // privado — qualquer owner/admin podia apontar `url` pra rede interna
  // (169.254.169.254, localhost, 10.x etc.) e o mcp-discover-tools faria a
  // requisição por eles, devolvendo o corpo da resposta (SSRF com leitura).
  if (!isPublicHttpUrl(url)) {
    return json({ error: 'A URL do servidor MCP deve ser http:// ou https:// pública (não local/privada)' }, 400, origin)
  }

  const authFields: AuthFields = {
    auth_type: authType as AuthFields['auth_type'],
    bearer_token: typeof body.bearer_token === 'string' ? body.bearer_token : undefined,
    basic_username: typeof body.basic_username === 'string' ? body.basic_username : undefined,
    basic_password: typeof body.basic_password === 'string' ? body.basic_password : undefined,
    custom_headers: Array.isArray(body.custom_headers) ? body.custom_headers : undefined,
    oauth_client_id: typeof body.oauth_client_id === 'string' ? body.oauth_client_id : undefined,
    oauth_client_secret: typeof body.oauth_client_secret === 'string' ? body.oauth_client_secret : undefined,
    oauth_token_url: typeof body.oauth_token_url === 'string' ? body.oauth_token_url : undefined,
    oauth_scope: typeof body.oauth_scope === 'string' ? body.oauth_scope : undefined,
  }

  const validation = validateAuthFields(authFields)
  if (!validation.valid) return json({ error: validation.error }, 400, origin)

  if (authFields.oauth_token_url && !isPublicHttpUrl(authFields.oauth_token_url)) {
    return json({ error: 'A URL de token OAuth deve ser http:// ou https:// pública (não local/privada)' }, 400, origin)
  }

  const secretValue = buildVaultSecretValue(authFields)

  let vaultSecretId: string | null = null
  if (secretValue) {
    const vaultSecretName = `mcp_${orgId}_${Date.now()}`
    const { data: secretId, error: vaultErr } = await supabase
      .rpc('create_ai_vault_secret', {
        p_secret: secretValue,
        p_name: vaultSecretName,
        p_description: `MCP server auth (${authType}): ${name} — org ${orgId}`,
      })
    if (vaultErr || !secretId) {
      console.error('[save-mcp-server] vault error:', vaultErr?.message)
      return json({ error: 'Erro ao armazenar as credenciais de autenticação' }, 500, origin)
    }
    vaultSecretId = secretId as string
  }

  const { data: server, error: insertErr } = await supabase
    .from('mcp_servers')
    .insert({
      org_id: orgId,
      created_by: user.id,
      name,
      url,
      auth_type: authType,
      vault_secret_id: vaultSecretId,
      oauth_token_url: authFields.oauth_token_url ?? null,
      oauth_client_id: authFields.oauth_client_id ?? null,
      oauth_scope: authFields.oauth_scope ?? null,
    })
    .select('id')
    .single()

  if (insertErr || !server) {
    if (vaultSecretId) {
      const { error: rollbackErr } = await supabase.rpc('delete_ai_vault_secret', { p_secret_id: vaultSecretId })
      if (rollbackErr) console.warn('[save-mcp-server] rollback do vault falhou:', rollbackErr)
    }
    console.error('[save-mcp-server] insert error:', insertErr?.message)
    return json({ error: 'Erro ao salvar servidor MCP' }, 500, origin)
  }

  return json({ id: server.id }, 201, origin)
})
