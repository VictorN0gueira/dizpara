// Helper compartilhado pra Edge Functions admin: valida JWT, checa is_platform_admin,
// retorna client com service_role + admin_id pra audit. Padrão de defesa em camadas:
// banco (RLS + função SECURITY DEFINER), edge function (este helper), frontend (hook).

import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY     = Deno.env.get('SUPABASE_ANON_KEY')!

export interface AdminContext {
  adminId: string
  adminEmail: string
  ipAddress: string | null
  adminClient: SupabaseClient   // service_role — bypass RLS
}

export class AdminAuthError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export async function requireAdmin(req: Request): Promise<AdminContext> {
  const authHeader = req.headers.get('Authorization') ?? ''
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  if (!jwt) throw new AdminAuthError(401, 'Não autenticado')

  // 1) Valida JWT usando ANON_KEY (Supabase faz o resto)
  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  })
  const { data: { user }, error: userErr } = await userClient.auth.getUser(jwt)
  if (userErr || !user) throw new AdminAuthError(401, 'Sessão inválida')

  // 2) Checa is_platform_admin via RPC (SECURITY DEFINER)
  const { data: isAdmin, error: rpcErr } = await userClient.rpc('is_platform_admin')
  if (rpcErr) throw new AdminAuthError(500, 'Erro ao verificar permissão')
  if (isAdmin !== true) throw new AdminAuthError(403, 'Acesso negado')

  // 3) Cliente com service_role pra bypassar RLS nas mutações
  const adminClient = createClient(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  // IP — útil pro audit log
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    req.headers.get('cf-connecting-ip') ??
    null

  return {
    adminId: user.id,
    adminEmail: user.email ?? '',
    ipAddress: ip,
    adminClient,
  }
}

// Helper pra registrar audit log de forma consistente.
// IMPORTANTE: dá throw em falha — não fazemos mutação silenciosa sem trilha.
// Se audit falhar, a ação já rolou no banco e o admin recebe 500 (deve verificar manualmente).
//
// Achado (Fase 2 da mega-auditoria, "log de auditoria não-atômico com a
// mutação"): como cada ação de admin-actions faz a mutação via um round-trip
// REST e o audit log via outro (não há transação única cross-statement
// exposta pelo PostgREST), uma falha TRANSIENTE (blip de rede, contenção
// momentânea do banco) bem no meio faz a mutação já ter acontecido, mas o
// audit falhar. Corrigir isso de forma 100% atômica exigiria reescrever
// cada uma das ~30 ações desta Edge Function como uma RPC própria (mutação +
// insert de audit na mesma transação Postgres) — desproporcional ao ganho
// aqui. Retry curto (3 tentativas, backoff) cobre a maioria das falhas reais
// (transientes) sem essa reescrita; uma falha persistente ainda cai no
// fallback já existente (500 + admin verifica manualmente).
export async function auditLog(
  ctx: AdminContext,
  entry: {
    action: string
    target_org_id?: string | null
    target_user_id?: string | null
    before?: unknown
    after?: unknown
    metadata?: unknown
  },
): Promise<string> {
  const row = {
    admin_id: ctx.adminId,
    action: entry.action,
    target_org_id: entry.target_org_id ?? null,
    target_user_id: entry.target_user_id ?? null,
    before: entry.before ?? null,
    after: entry.after ?? null,
    metadata: entry.metadata ?? null,
    ip_address: ctx.ipAddress,
  }

  const ATTEMPTS = 3
  let lastError: unknown = null
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const { data, error } = await ctx.adminClient
      .from('admin_audit_log')
      .insert(row)
      .select('id')
      .single()
    if (!error && data) return data.id
    lastError = error
    if (attempt < ATTEMPTS) await new Promise(r => setTimeout(r, 200 * attempt))
  }

  console.error('[admin-audit] FALHA CRÍTICA ao gravar audit (3 tentativas):', lastError)
  throw new Error('Falha ao gravar audit log — verifique manualmente se a ação foi aplicada')
}

// Validador de UUID v4 — bloqueia payloads malformados antes de chegar no Postgres
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function isValidUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v)
}

// Validador de email — RFC simplificado mas rigoroso o suficiente pra bloquear lixo
// (`@`, `foo@`, `@bar`, etc.) que passariam num `.includes('@')`.
// Deixa o Supabase Auth fazer a validação final.
const EMAIL_RE = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$/
export function isValidEmail(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 254 && EMAIL_RE.test(v)
}

export function jsonResponse(body: unknown, status = 200, req?: Request) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(req) },
  })
}

// CORS: a defesa REAL é JWT + is_platform_admin (camadas 1 e 2). Esta camada
// é defense-in-depth contra CSRF se JWT vazar. Whitelist estrita anterior
// bloqueava previews/staging/qualquer subdomínio — quebrava "tudo no admin
// dá Failed to fetch" mesmo quando a função executava OK no backend.
//
// Política agora: reflete o origin se for HTTPS de domínio próprio ou
// localhost (qualquer porta). Senão devolve vazio (browser bloqueia).
function isAllowedOrigin(origin: string): boolean {
  if (!origin) return false
  try {
    const u = new URL(origin)
    // Localhost: aceita qualquer porta em http (dev)
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return true
    // Domínio próprio (inclui subdomínios — www, app, staging, preview)
    if (u.protocol === 'https:' && /(^|\.)dizpara\.com$/i.test(u.hostname)) return true
    return false
  } catch {
    return false
  }
}

export function corsHeaders(req?: Request) {
  const origin = req?.headers.get('origin') ?? ''
  // Para origens desconhecidas omitimos o header Access-Control-Allow-Origin.
  // O browser bloqueará a resposta — que é o comportamento correto para requisições
  // cross-origin de origens não autorizadas. Omitir é mais seguro que devolver '*'
  // porque '*' permitiria CSRF de qualquer domínio (mesmo que a defesa real seja
  // JWT + is_platform_admin, defense-in-depth requer que CORS não seja aberto).
  // Server-to-server (sem origin header) → sem Allow-Origin também; não causa
  // "Failed to fetch" porque o browser não faz preflight em chamadas não-navegador.
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
  if (origin && isAllowedOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin
  }
  return headers
}

// Helper: verifica se um user_id é platform admin (pra proteger lateral movement)
export async function isTargetPlatformAdmin(ctx: AdminContext, userId: string): Promise<boolean> {
  const { count } = await ctx.adminClient
    .from('platform_admins')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId)
  return (count ?? 0) > 0
}
