import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { mcpListTools, type McpServerAuth } from '../_shared/mcpClient.ts'
import { isPublicHttpUrlResolved } from '../_shared/evolution.ts'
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
    .select('org_id')
    .eq('id', user.id)
    .single()
  if (profileErr || !profile) return json({ error: 'Perfil não encontrado' }, 404, origin)
  const orgId: string = profile.org_id

  // Pagamento em dia (2026-10-04): descobrir ferramentas faz chamada de saída ao servidor MCP.
  const subGuard = await requireActiveSubscription(supabase, orgId)
  if (subGuard) return subGuard

  let body: { mcp_server_id?: unknown }
  try {
    body = await req.json()
  } catch (e) {
    await logError(supabase, { functionName: 'mcp-discover-tools', error: e, orgId })
    return json({ error: 'Payload JSON inválido' }, 400, origin)
  }
  const serverId = typeof body.mcp_server_id === 'string' ? body.mcp_server_id : ''
  if (!serverId) return json({ error: 'mcp_server_id é obrigatório' }, 400, origin)

  const { data: server, error: serverErr } = await supabase
    .from('mcp_servers')
    .select('id, url, auth_type, oauth_token_url, oauth_client_id, oauth_scope')
    .eq('id', serverId)
    .eq('org_id', orgId)
    .single()
  if (serverErr || !server) return json({ error: 'Servidor MCP não encontrado para esta organização' }, 404, origin)

  // Fase 2.7 (ALTO): revalida o host mesmo tendo confiado em save-mcp-server
  // no momento do cadastro — a RLS de mcp_servers (357/363) só passou a
  // restringir escrita a owner/admin nesta mesma rodada de correção; até
  // então (e em qualquer lacuna futura de RLS) um UPDATE direto via
  // PostgREST podia trocar a URL para um alvo interno sem passar pelo gate.
  // Este processo é quem faz o fetch e devolve o erro/corpo ao usuário (SSRF com leitura), então resolve o DNS e
  // exige IP público (mesma regra do cadastro); a versão síncrona não vê um domínio que aponta para a rede interna.
  if (!(await isPublicHttpUrlResolved(server.url))) {
    return json({ error: 'A URL cadastrada para este servidor MCP não é mais válida (rede privada/local).' }, 400, origin)
  }
  // A URL do token OAuth também é buscada por ESTE processo (POST com client_id/client_secret) e ninguém a
  // conferia no uso: só o cadastro, com a regra fraca. Mesma regra do servidor.
  if (server.oauth_token_url && !(await isPublicHttpUrlResolved(server.oauth_token_url))) {
    return json({ error: 'A URL de token OAuth cadastrada para este servidor MCP não é mais válida (rede privada/local).' }, 400, origin)
  }

  const { data: keyData } = await supabase.rpc('get_mcp_server_key', {
    p_server_id: serverId,
    p_org_id: orgId,
  })
  const auth: McpServerAuth = {
    authType: server.auth_type as McpServerAuth['authType'],
    secret: keyData ? (keyData as string) : undefined,
    oauthTokenUrl: server.oauth_token_url ?? undefined,
    oauthClientId: server.oauth_client_id ?? undefined,
    oauthScope: server.oauth_scope ?? undefined,
  }

  try {
    const tools = await mcpListTools(server.url, auth)
    return json({ tools }, 200, origin)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    await logError(supabase, { functionName: 'mcp-discover-tools', error: err, orgId })
    console.error('[mcp-discover-tools] handshake error:', msg)
    return json({ error: `Não foi possível conectar ao servidor MCP: ${msg}` }, 502, origin)
  }
})
