// Edge Function única que centraliza TODAS as mutações do painel SuperAdmin.
// Padrão: valida JWT → checa is_platform_admin → executa com service_role → audit log.
// Nenhuma outra função admin deve aceitar mutações — toda escrita passa por aqui.

import {
  requireAdmin, auditLog, jsonResponse, corsHeaders, AdminAuthError, isTargetPlatformAdmin,
} from '../_shared/admin-auth.ts'

const PLAN_DEFAULT_LIMITS: Record<string, number> = {
  inicial: 2500,
  pro: 6000,
  business: 15000,
}

interface Payload {
  action: string
  payload?: Record<string, unknown>
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders() })
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Método não permitido' }, 405)
  }

  let ctx
  try {
    ctx = await requireAdmin(req)
  } catch (e) {
    if (e instanceof AdminAuthError) return jsonResponse({ error: e.message }, e.status)
    console.error('[admin-actions] auth error:', e)
    return jsonResponse({ error: 'Erro de autenticação' }, 500)
  }

  let body: Payload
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
      case 'update_org_plan':         return await updateOrgPlan(ctx, payload)
      case 'update_org_leads':        return await updateOrgLeads(ctx, payload)
      case 'create_user_org':         return await createUserOrg(ctx, payload)
      case 'suspend_org':             return await suspendOrg(ctx, payload)
      case 'unsuspend_org':           return await unsuspendOrg(ctx, payload)
      case 'grant_admin':             return await grantAdmin(ctx, payload)
      case 'revoke_admin':            return await revokeAdmin(ctx, payload)
      case 'rename_org':              return await renameOrg(ctx, payload)
      case 'reset_org_leads_cycle':   return await resetOrgLeadsCycle(ctx, payload)
      case 'delete_org':              return await deleteOrg(ctx, payload)
      case 'update_user_profile':     return await updateUserProfile(ctx, payload)
      case 'reset_user_password':     return await resetUserPassword(ctx, payload)
      case 'delete_user':             return await deleteUser(ctx, payload)
      default:
        return jsonResponse({ error: `Action desconhecida: ${action}` }, 400)
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Erro interno'
    console.error(`[admin-actions] ${action} erro:`, e)
    return jsonResponse({ error: msg }, 500)
  }
})

// ─── Handlers ────────────────────────────────────────────────────────────────

async function updateOrgPlan(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  const orgId   = String(p.org_id ?? '')
  const newPlan = String(p.plan ?? '')
  if (!orgId) return jsonResponse({ error: 'org_id obrigatório' }, 400)
  if (!['inicial', 'pro', 'business'].includes(newPlan)) {
    return jsonResponse({ error: 'plan inválido' }, 400)
  }

  const { data: before, error: bErr } = await ctx.adminClient
    .from('organizations').select('id, name, plan, leads_limit').eq('id', orgId).maybeSingle()
  if (bErr || !before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  // leads_limit explícito vence; senão usa default do plano
  const newLimit = typeof p.leads_limit === 'number' && p.leads_limit > 0
    ? Math.floor(p.leads_limit)
    : PLAN_DEFAULT_LIMITS[newPlan]

  const { data: after, error: uErr } = await ctx.adminClient
    .from('organizations')
    .update({ plan: newPlan, leads_limit: newLimit })
    .eq('id', orgId)
    .select('id, name, plan, leads_limit')
    .single()
  if (uErr) throw uErr

  // Também atualiza a subscription pra refletir o plano (sem mexer em Stripe — ação admin)
  await ctx.adminClient
    .from('subscriptions')
    .update({ plan: newPlan, status: 'active' })
    .eq('org_id', orgId)

  const auditId = await auditLog(ctx, {
    action: 'update_org_plan',
    target_org_id: orgId,
    before,
    after,
  })
  return jsonResponse({ ok: true, audit_id: auditId, after })
}

async function updateOrgLeads(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  const orgId = String(p.org_id ?? '')
  const newLimit = Number(p.leads_limit)
  if (!orgId) return jsonResponse({ error: 'org_id obrigatório' }, 400)
  if (!Number.isFinite(newLimit) || newLimit < 0) {
    return jsonResponse({ error: 'leads_limit inválido' }, 400)
  }

  const { data: before, error: bErr } = await ctx.adminClient
    .from('organizations').select('id, name, leads_limit, leads_used').eq('id', orgId).maybeSingle()
  if (bErr || !before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  const { data: after, error: uErr } = await ctx.adminClient
    .from('organizations')
    .update({ leads_limit: Math.floor(newLimit) })
    .eq('id', orgId)
    .select('id, name, leads_limit, leads_used')
    .single()
  if (uErr) throw uErr

  const auditId = await auditLog(ctx, {
    action: 'update_org_leads',
    target_org_id: orgId,
    before,
    after,
  })
  return jsonResponse({ ok: true, audit_id: auditId, after })
}

async function createUserOrg(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  const email     = String(p.email ?? '').trim().toLowerCase()
  const password  = String(p.password ?? '')
  const userName  = String(p.user_name ?? '').trim() || email.split('@')[0]
  const orgName   = String(p.org_name ?? '').trim() || `${userName}'s Org`
  const plan      = String(p.plan ?? 'inicial')
  const leadsLimit = typeof p.leads_limit === 'number' && p.leads_limit > 0
    ? Math.floor(p.leads_limit)
    : PLAN_DEFAULT_LIMITS[plan] ?? 2500

  if (!email || !email.includes('@')) return jsonResponse({ error: 'Email inválido' }, 400)
  if (password.length < 8) return jsonResponse({ error: 'Senha precisa ter ao menos 8 caracteres' }, 400)
  if (!['inicial', 'pro', 'business'].includes(plan)) return jsonResponse({ error: 'plan inválido' }, 400)

  // 1) Cria user em auth (já confirmado, sem precisar de email check)
  const { data: created, error: createErr } = await ctx.adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { name: userName, created_by_admin: ctx.adminId },
  })
  if (createErr || !created.user) {
    return jsonResponse({ error: createErr?.message ?? 'Falha ao criar usuário' }, 400)
  }
  const newUserId = created.user.id

  // O trigger handle_new_user já criou org + profile + subscription com plan='inicial'.
  // Precisamos pegar a org criada e aplicar o plano/limite desejado.
  const { data: profile } = await ctx.adminClient
    .from('profiles').select('org_id').eq('id', newUserId).maybeSingle()
  const orgId = profile?.org_id
  if (!orgId) {
    // Cleanup: deleta o user se algo deu errado no trigger
    await ctx.adminClient.auth.admin.deleteUser(newUserId)
    return jsonResponse({ error: 'Trigger handle_new_user falhou — usuário removido' }, 500)
  }

  // Atualiza org com nome customizado + plano + limite
  await ctx.adminClient
    .from('organizations')
    .update({ name: orgName, plan, leads_limit: leadsLimit })
    .eq('id', orgId)

  // Atualiza profile com nome
  await ctx.adminClient
    .from('profiles')
    .update({ name: userName })
    .eq('id', newUserId)

  // Marca subscription como active (admin grant) e seta plano correto
  await ctx.adminClient
    .from('subscriptions')
    .update({
      plan,
      status: 'active',
      stripe_subscription_id: `admin_grant_${newUserId.slice(0, 8)}`,
    })
    .eq('org_id', orgId)

  const auditId = await auditLog(ctx, {
    action: 'create_user_org',
    target_org_id: orgId,
    target_user_id: newUserId,
    after: { email, user_name: userName, org_name: orgName, plan, leads_limit: leadsLimit },
  })

  return jsonResponse({
    ok: true,
    audit_id: auditId,
    user_id: newUserId,
    org_id: orgId,
  })
}

async function suspendOrg(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  const orgId  = String(p.org_id ?? '')
  const reason = String(p.reason ?? '').trim() || 'Suspensa por administrador'
  if (!orgId) return jsonResponse({ error: 'org_id obrigatório' }, 400)

  const { data: before } = await ctx.adminClient
    .from('organizations').select('id, name, suspended_at, suspended_reason').eq('id', orgId).maybeSingle()
  if (!before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  // Anti-lateral-movement: bloqueia suspender org que contenha platform admin
  // (suspender = tirar acesso = via indireta de bloquear outro admin).
  const { data: usersInOrg } = await ctx.adminClient
    .from('profiles').select('id').eq('org_id', orgId)
  const userIds = (usersInOrg ?? []).map(u => u.id)
  if (userIds.length > 0) {
    const { data: adminsInOrg } = await ctx.adminClient
      .from('platform_admins').select('user_id').in('user_id', userIds)
    if (adminsInOrg && adminsInOrg.length > 0) {
      return jsonResponse({
        error: 'Esta org contém platform admin(s) — revogue o acesso admin antes de suspender',
      }, 403)
    }
  }

  const { data: after, error } = await ctx.adminClient
    .from('organizations')
    .update({
      suspended_at: new Date().toISOString(),
      suspended_reason: reason,
      suspended_by: ctx.adminId,
    })
    .eq('id', orgId)
    .select('id, name, suspended_at, suspended_reason, suspended_by')
    .single()
  if (error) throw error

  const auditId = await auditLog(ctx, {
    action: 'suspend_org',
    target_org_id: orgId,
    before, after,
    metadata: { reason },
  })
  return jsonResponse({ ok: true, audit_id: auditId, after })
}

async function unsuspendOrg(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  const orgId = String(p.org_id ?? '')
  if (!orgId) return jsonResponse({ error: 'org_id obrigatório' }, 400)

  const { data: before } = await ctx.adminClient
    .from('organizations').select('id, name, suspended_at, suspended_reason').eq('id', orgId).maybeSingle()
  if (!before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  const { data: after, error } = await ctx.adminClient
    .from('organizations')
    .update({ suspended_at: null, suspended_reason: null, suspended_by: null })
    .eq('id', orgId)
    .select('id, name, suspended_at')
    .single()
  if (error) throw error

  const auditId = await auditLog(ctx, {
    action: 'unsuspend_org',
    target_org_id: orgId,
    before, after,
  })
  return jsonResponse({ ok: true, audit_id: auditId, after })
}

async function grantAdmin(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  const userId = String(p.user_id ?? '')
  const notes  = typeof p.notes === 'string' ? p.notes : null
  if (!userId) return jsonResponse({ error: 'user_id obrigatório' }, 400)

  // Confirma que o user existe
  const { data: { user }, error: uErr } = await ctx.adminClient.auth.admin.getUserById(userId)
  if (uErr || !user) return jsonResponse({ error: 'Usuário não encontrado' }, 404)

  const { error: insErr } = await ctx.adminClient
    .from('platform_admins')
    .insert({ user_id: userId, granted_by: ctx.adminId, notes })
  if (insErr) {
    if (insErr.code === '23505') return jsonResponse({ error: 'Usuário já é platform admin' }, 409)
    throw insErr
  }

  const auditId = await auditLog(ctx, {
    action: 'grant_admin',
    target_user_id: userId,
    after: { email: user.email, notes },
  })
  return jsonResponse({ ok: true, audit_id: auditId })
}

async function revokeAdmin(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  const userId = String(p.user_id ?? '')
  if (!userId) return jsonResponse({ error: 'user_id obrigatório' }, 400)

  // Proteção: não pode revogar a si mesmo se for o último admin
  const { count, error: cErr } = await ctx.adminClient
    .from('platform_admins')
    .select('*', { count: 'exact', head: true })
  if (cErr) throw cErr
  if ((count ?? 0) <= 1 && userId === ctx.adminId) {
    return jsonResponse({ error: 'Não pode revogar o último platform admin' }, 400)
  }

  const { data: { user } } = await ctx.adminClient.auth.admin.getUserById(userId)

  const { error: delErr } = await ctx.adminClient
    .from('platform_admins')
    .delete()
    .eq('user_id', userId)
  if (delErr) throw delErr

  const auditId = await auditLog(ctx, {
    action: 'revoke_admin',
    target_user_id: userId,
    before: { email: user?.email },
  })
  return jsonResponse({ ok: true, audit_id: auditId })
}

async function renameOrg(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  const orgId   = String(p.org_id ?? '')
  const newName = String(p.name ?? '').trim()
  if (!orgId)   return jsonResponse({ error: 'org_id obrigatório' }, 400)
  if (newName.length < 2 || newName.length > 80) {
    return jsonResponse({ error: 'Nome deve ter entre 2 e 80 caracteres' }, 400)
  }

  const { data: before } = await ctx.adminClient
    .from('organizations').select('id, name, slug').eq('id', orgId).maybeSingle()
  if (!before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  const { data: after, error } = await ctx.adminClient
    .from('organizations')
    .update({ name: newName })
    .eq('id', orgId)
    .select('id, name, slug')
    .single()
  if (error) throw error

  const auditId = await auditLog(ctx, { action: 'rename_org', target_org_id: orgId, before, after })
  return jsonResponse({ ok: true, audit_id: auditId, after })
}

async function resetOrgLeadsCycle(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  const orgId = String(p.org_id ?? '')
  if (!orgId) return jsonResponse({ error: 'org_id obrigatório' }, 400)

  const { data: before } = await ctx.adminClient
    .from('organizations').select('id, name, leads_used, leads_cycle_start').eq('id', orgId).maybeSingle()
  if (!before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  const { data: after, error } = await ctx.adminClient
    .from('organizations')
    .update({ leads_used: 0, leads_cycle_start: new Date().toISOString() })
    .eq('id', orgId)
    .select('id, name, leads_used, leads_cycle_start')
    .single()
  if (error) throw error

  const auditId = await auditLog(ctx, { action: 'reset_org_leads_cycle', target_org_id: orgId, before, after })
  return jsonResponse({ ok: true, audit_id: auditId, after })
}

async function deleteOrg(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  const orgId = String(p.org_id ?? '')
  const confirmName = String(p.confirm_name ?? '').trim()
  if (!orgId) return jsonResponse({ error: 'org_id obrigatório' }, 400)

  const { data: before } = await ctx.adminClient
    .from('organizations').select('id, name, slug, plan, leads_used').eq('id', orgId).maybeSingle()
  if (!before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  // Confirmação por digitação do nome exato — proteção contra delete acidental
  if (confirmName !== before.name) {
    return jsonResponse({ error: 'Confirmação inválida — digite o nome exato da organização' }, 400)
  }

  // Buscar profiles + users dessa org pra deletar auth.users também
  const { data: profilesToDelete } = await ctx.adminClient
    .from('profiles').select('id').eq('org_id', orgId)
  const userIds = (profilesToDelete ?? []).map(p => p.id)

  // Anti-lateral-movement: não pode deletar org que contenha platform admin.
  // Caso contrário, deletar a org seria um caminho indireto pra tirar acesso do admin.
  if (userIds.length > 0) {
    const { data: adminsInOrg } = await ctx.adminClient
      .from('platform_admins').select('user_id').in('user_id', userIds)
    if (adminsInOrg && adminsInOrg.length > 0) {
      return jsonResponse({
        error: 'Esta org contém platform admin(s) — revogue o acesso admin antes de excluir',
      }, 403)
    }
  }

  // CASCADE deleta profiles, subscriptions, leads, campaigns, etc. (FKs com ON DELETE CASCADE)
  const { error: delErr } = await ctx.adminClient
    .from('organizations').delete().eq('id', orgId)
  if (delErr) throw delErr

  // Deleta os auth.users que pertenciam à org (não há cascade no auth.users)
  const failedDeletes: string[] = []
  for (const uid of userIds) {
    const { error } = await ctx.adminClient.auth.admin.deleteUser(uid)
    if (error) failedDeletes.push(uid)
  }

  const auditId = await auditLog(ctx, {
    action: 'delete_org',
    target_org_id: orgId,
    before,
    metadata: { deleted_user_count: userIds.length - failedDeletes.length, failed_user_deletes: failedDeletes },
  })
  return jsonResponse({
    ok: true,
    audit_id: auditId,
    deleted_users: userIds.length - failedDeletes.length,
    failed_user_deletes: failedDeletes.length,
  })
}

async function updateUserProfile(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  const userId = String(p.user_id ?? '')
  if (!userId) return jsonResponse({ error: 'user_id obrigatório' }, 400)

  // Anti-lateral-movement: não permite editar perfil de outro platform admin
  // (revogar acesso admin antes, depois editar).
  if (userId !== ctx.adminId && await isTargetPlatformAdmin(ctx, userId)) {
    return jsonResponse({
      error: 'Alvo é um platform admin — revogue o acesso admin antes de editar o perfil',
    }, 403)
  }

  const updates: Record<string, unknown> = {}
  if (typeof p.name === 'string') {
    const n = p.name.trim()
    if (n.length < 1 || n.length > 80) return jsonResponse({ error: 'Nome inválido (1-80 chars)' }, 400)
    updates.name = n
  }
  if (typeof p.role === 'string') {
    if (!['owner', 'admin', 'member'].includes(p.role)) return jsonResponse({ error: 'Role inválido' }, 400)
    updates.role = p.role
  }
  if (Object.keys(updates).length === 0) {
    return jsonResponse({ error: 'Nada para atualizar' }, 400)
  }

  const { data: before } = await ctx.adminClient
    .from('profiles').select('id, name, role, org_id').eq('id', userId).maybeSingle()
  if (!before) return jsonResponse({ error: 'Usuário não encontrado' }, 404)

  const { data: after, error } = await ctx.adminClient
    .from('profiles').update(updates).eq('id', userId).select('id, name, role, org_id').single()
  if (error) throw error

  const auditId = await auditLog(ctx, {
    action: 'update_user_profile',
    target_user_id: userId,
    target_org_id: before.org_id,
    before, after,
  })
  return jsonResponse({ ok: true, audit_id: auditId, after })
}

async function resetUserPassword(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  const userId = String(p.user_id ?? '')
  const newPassword = String(p.new_password ?? '')
  if (!userId) return jsonResponse({ error: 'user_id obrigatório' }, 400)
  if (newPassword.length < 8) return jsonResponse({ error: 'Senha precisa ter ao menos 8 caracteres' }, 400)

  // Anti-lateral-movement: não permite mexer em outro platform admin.
  // Pra resetar senha de outro admin, revogue o admin dele primeiro.
  if (userId !== ctx.adminId && await isTargetPlatformAdmin(ctx, userId)) {
    return jsonResponse({
      error: 'Alvo é um platform admin — revogue o acesso admin primeiro antes de mexer na conta',
    }, 403)
  }

  const { data: { user }, error: getErr } = await ctx.adminClient.auth.admin.getUserById(userId)
  if (getErr || !user) return jsonResponse({ error: 'Usuário não encontrado' }, 404)

  const { error } = await ctx.adminClient.auth.admin.updateUserById(userId, { password: newPassword })
  if (error) throw error

  // Audit NÃO grava senha — apenas que aconteceu
  const auditId = await auditLog(ctx, {
    action: 'reset_user_password',
    target_user_id: userId,
    metadata: { email: user.email },
  })
  return jsonResponse({ ok: true, audit_id: auditId })
}

async function deleteUser(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  const userId = String(p.user_id ?? '')
  if (!userId) return jsonResponse({ error: 'user_id obrigatório' }, 400)
  if (userId === ctx.adminId) return jsonResponse({ error: 'Não pode deletar a si mesmo' }, 400)

  // Anti-lateral-movement: bloqueia deletar outro platform admin.
  // Pra excluir um platform admin, revogue o acesso admin antes.
  if (await isTargetPlatformAdmin(ctx, userId)) {
    return jsonResponse({
      error: 'Alvo é um platform admin — revogue o acesso admin antes de excluir',
    }, 403)
  }

  const { data: { user }, error: getErr } = await ctx.adminClient.auth.admin.getUserById(userId)
  if (getErr || !user) return jsonResponse({ error: 'Usuário não encontrado' }, 404)

  // Pega contexto pro audit antes de deletar
  const { data: profile } = await ctx.adminClient
    .from('profiles').select('id, name, role, org_id').eq('id', userId).maybeSingle()

  // Se for o último membro da org, bloqueia (deleta org pelo delete_org)
  if (profile?.org_id) {
    const { count } = await ctx.adminClient
      .from('profiles').select('*', { count: 'exact', head: true }).eq('org_id', profile.org_id)
    if ((count ?? 0) <= 1) {
      return jsonResponse({
        error: 'Este é o único usuário da org — use "Excluir organização" para deletar org+usuário juntos',
      }, 400)
    }
  }

  const { error } = await ctx.adminClient.auth.admin.deleteUser(userId)
  if (error) throw error

  const auditId = await auditLog(ctx, {
    action: 'delete_user',
    target_user_id: userId,
    target_org_id: profile?.org_id ?? null,
    before: { email: user.email, name: profile?.name, role: profile?.role },
  })
  return jsonResponse({ ok: true, audit_id: auditId })
}
