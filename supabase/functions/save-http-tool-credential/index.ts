// Fase 26.6 (Ultimate Code Review — ALTO): salva o segredo de um nó HTTP
// (Bearer token / senha Basic Auth / valor de API key) no Vault, em vez de
// deixá-lo em texto puro dentro de flow_automations.nodes. Mesmo padrão de
// save-ai-credential — a diferença é que aqui não há "provider" nem
// reuso entre nós: cada credencial é criada pra 1 nó específico (o
// composer troca o credential_id inteiro quando o usuário edita o valor).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY     = Deno.env.get('SUPABASE_ANON_KEY')!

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

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(origin) })
  }
  if (req.method !== 'POST') {
    return json({ error: 'Método não permitido' }, 405, origin)
  }

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) {
    return json({ error: 'Não autorizado' }, 401, origin)
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const anonClient = createClient(SUPABASE_URL, ANON_KEY)

  const { data: { user }, error: authErr } = await anonClient.auth.getUser(jwt)
  if (authErr || !user) {
    return json({ error: 'Token inválido' }, 401, origin)
  }

  const { data: profile, error: profileErr } = await supabase
    .from('profiles')
    .select('org_id')
    .eq('id', user.id)
    .single()
  if (profileErr || !profile) {
    return json({ error: 'Perfil não encontrado' }, 404, origin)
  }
  // Sem restrição de role adicional: editar um fluxo já exige acesso ao
  // editor, que não é owner/admin-only hoje — este endpoint só move um
  // valor que o usuário JÁ estava autorizado a digitar no node pra dentro
  // do Vault, não amplia nem restringe quem pode configurar um nó HTTP.
  const orgId: string = profile.org_id

  // Pagamento em dia (2026-10-04): grava segredo no Vault para um nó HTTP de fluxo.
  const subGuard = await requireActiveSubscription(supabase, orgId)
  if (subGuard) return subGuard

  let body: { secret?: unknown; label?: unknown; previous_credential_id?: unknown }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Payload JSON inválido' }, 400, origin)
  }

  const secret = typeof body.secret === 'string' ? body.secret : ''
  const label = typeof body.label === 'string' ? body.label.slice(0, 80) : null
  const previousCredentialId = typeof body.previous_credential_id === 'string' ? body.previous_credential_id : null

  if (!secret) {
    return json({ error: 'O campo "secret" não pode ficar vazio' }, 400, origin)
  }

  const vaultSecretName = `http_tool_${orgId}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`
  const { data: vaultSecretId, error: vaultErr } = await supabase
    .rpc('create_ai_vault_secret', {
      p_secret: secret,
      p_name: vaultSecretName,
      p_description: `HTTP tool credential — org ${orgId}`,
    })
  if (vaultErr || !vaultSecretId) {
    console.error('[save-http-tool-credential] vault error:', vaultErr?.message)
    return json({ error: 'Erro ao armazenar credencial' }, 500, origin)
  }

  const { data: cred, error: insertErr } = await supabase
    .from('http_tool_credentials')
    .insert({ org_id: orgId, created_by: user.id, label, vault_secret_id: vaultSecretId })
    .select('id')
    .single()

  if (insertErr || !cred) {
    const { error: rollbackErr } = await supabase.rpc('delete_ai_vault_secret', { p_secret_id: vaultSecretId })
    if (rollbackErr) console.warn('[save-http-tool-credential] rollback do vault falhou:', rollbackErr)
    console.error('[save-http-tool-credential] insert error:', insertErr?.message)
    return json({ error: 'Erro ao salvar credencial' }, 500, origin)
  }

  // Substituiu uma credencial existente (usuário editou o valor de um nó já
  // salvo): apaga a antiga do Vault + tabela — não deixa órfã pra sempre.
  if (previousCredentialId) {
    const { data: prevCred } = await supabase
      .from('http_tool_credentials')
      .select('vault_secret_id')
      .eq('id', previousCredentialId)
      .eq('org_id', orgId)
      .maybeSingle()
    if (prevCred) {
      await supabase.from('http_tool_credentials').delete().eq('id', previousCredentialId).eq('org_id', orgId)
      await supabase.rpc('delete_ai_vault_secret', { p_secret_id: prevCred.vault_secret_id })
    }
  }

  return json({ id: cred.id }, 201, origin)
})
