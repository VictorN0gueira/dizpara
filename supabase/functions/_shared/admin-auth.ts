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
  const { data: { user }, error: userErr } = await userClient.auth.getUser()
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

// Helper pra registrar audit log de forma consistente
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
): Promise<string | null> {
  const { data, error } = await ctx.adminClient
    .from('admin_audit_log')
    .insert({
      admin_id: ctx.adminId,
      action: entry.action,
      target_org_id: entry.target_org_id ?? null,
      target_user_id: entry.target_user_id ?? null,
      before: entry.before ?? null,
      after: entry.after ?? null,
      metadata: entry.metadata ?? null,
      ip_address: ctx.ipAddress,
    })
    .select('id')
    .single()
  if (error) {
    console.error('[admin-audit] falha ao gravar audit:', error)
    return null
  }
  return data.id
}

export function jsonResponse(body: unknown, status = 200, req?: Request) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(req) },
  })
}

// Whitelist de origens — produção + dev. Origem fora dessa lista volta sem CORS,
// browser bloqueia. Não é a defesa principal (JWT é) mas é defense-in-depth contra
// CSRF de outros sites que tenham roubado o JWT.
const ALLOWED_ORIGINS = new Set([
  'https://diz-para.vnone.com.br',
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:4173',
])

export function corsHeaders(req?: Request) {
  const origin = req?.headers.get('origin') ?? ''
  const allow = ALLOWED_ORIGINS.has(origin) ? origin : ''
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}

// Helper: verifica se um user_id é platform admin (pra proteger lateral movement)
export async function isTargetPlatformAdmin(ctx: AdminContext, userId: string): Promise<boolean> {
  const { count } = await ctx.adminClient
    .from('platform_admins')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId)
  return (count ?? 0) > 0
}
