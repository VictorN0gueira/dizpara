// Edge Function de leitura para o painel SuperAdmin.
// Auditada: leituras sensíveis (listagem de emails, dados de usuários) são registradas
// no admin_audit_log para rastreabilidade de acesso a PII.

import {
  requireAdmin, auditLog, jsonResponse, corsHeaders, AdminAuthError, isValidUuid,
} from '../_shared/admin-auth.ts'

type AdminCtx = Awaited<ReturnType<typeof requireAdmin>>

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) })
  if (req.method !== 'POST') return jsonResponse({ error: 'Método não permitido' }, 405, req)

  let ctx: AdminCtx
  try {
    ctx = await requireAdmin(req)
  } catch (e) {
    if (e instanceof AdminAuthError) return jsonResponse({ error: e.message }, e.status)
    console.error('[admin-read] auth error:', e)
    return jsonResponse({ error: 'Erro de autenticação' }, 500)
  }

  let body: { action: string; payload?: Record<string, unknown> }
  try {
    body = await req.json()
  } catch {
    return jsonResponse({ error: 'JSON inválido' }, 400)
  }

  const { action, payload = {} } = body
  if (!action || typeof action !== 'string') {
    return jsonResponse({ error: 'Campo "action" obrigatório' }, 400)
  }

  try {
    switch (action) {
      case 'get_org_stats':             return await getOrgStats(ctx, payload)
      case 'list_org_users_with_email': return await listOrgUsersWithEmail(ctx, payload)
      case 'list_all_users_with_email': return await listAllUsersWithEmail(ctx)
      default: return jsonResponse({ error: `Action desconhecida: ${action}` }, 400)
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Erro interno'
    console.error(`[admin-read] ${action} erro:`, e)
    return jsonResponse({ error: msg }, 500)
  }
})

async function getOrgStats(ctx: AdminCtx, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id as string

  const [leadsRes, campaignsRes] = await Promise.all([
    ctx.adminClient
      .from('leads')
      .select('created_at', { count: 'exact', head: false })
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(1),
    ctx.adminClient
      .from('campaigns')
      .select('created_at', { count: 'exact', head: false })
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(1),
  ])

  const leads_count = leadsRes.count ?? 0
  const campaigns_count = campaignsRes.count ?? 0
  const lastLead = (leadsRes.data as Array<{ created_at: string }>)?.[0]?.created_at ?? null
  const lastCampaign = (campaignsRes.data as Array<{ created_at: string }>)?.[0]?.created_at ?? null
  const last_activity = lastLead && lastCampaign
    ? (lastLead > lastCampaign ? lastLead : lastCampaign)
    : (lastLead ?? lastCampaign)

  return jsonResponse({ leads_count, campaigns_count, last_activity })
}

async function listOrgUsersWithEmail(ctx: AdminCtx, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id as string

  // Audit: listagem de emails de usuários de uma org é acesso a PII — registra trilha.
  await auditLog(ctx, { action: 'list_org_users_with_email', target_org_id: orgId })

  const { data: profiles, error } = await ctx.adminClient
    .from('profiles')
    .select('id, name, role, created_at, org_id')
    .eq('org_id', orgId)
    .order('created_at', { ascending: true })
  if (error) throw error

  const rows = (profiles ?? []) as Array<{ id: string; name: string; role: string; created_at: string; org_id: string }>

  const emailMap = new Map<string, string>()
  await Promise.all(
    rows.map(async (u) => {
      try {
        const { data: { user } } = await ctx.adminClient.auth.admin.getUserById(u.id)
        if (user?.email) emailMap.set(u.id, user.email)
      } catch {
        // skip individual lookup failures gracefully
      }
    })
  )

  const result = rows.map(u => ({ ...u, email: emailMap.get(u.id) ?? null }))
  return jsonResponse({ data: result })
}

async function listAllUsersWithEmail(ctx: AdminCtx) {
  // Audit: dump completo de todos os emails da plataforma — PII de alto impacto.
  await auditLog(ctx, { action: 'list_all_users_with_email' })
  const { data: { users }, error } = await ctx.adminClient.auth.admin.listUsers({
    page: 1,
    perPage: 1000,
  })
  if (error) throw error

  type AuthUser = { id: string; email?: string }
  const userIds = (users as AuthUser[]).map(u => u.id)
  if (userIds.length === 0) return jsonResponse({ data: [] })

  const { data: profiles } = await ctx.adminClient
    .from('profiles')
    .select('id, name, role, org_id, created_at')
    .in('id', userIds)

  type ProfileRow = { id: string; name: string; role: string; org_id: string; created_at: string }
  const profileMap = new Map<string, ProfileRow>(
    ((profiles ?? []) as ProfileRow[]).map(p => [p.id, p])
  )

  const result = (users as AuthUser[]).map(u => ({
    id: u.id,
    email: u.email ?? null,
    ...(profileMap.get(u.id) ?? {}),
  }))

  return jsonResponse({ data: result })
}
