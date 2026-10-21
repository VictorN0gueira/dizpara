// Edge Function única que centraliza TODAS as mutações do painel SuperAdmin.
// Padrão: valida JWT → checa is_platform_admin → executa com service_role → audit log.
// Nenhuma outra função admin deve aceitar mutações — toda escrita passa por aqui.

import Stripe from 'https://esm.sh/stripe@17?target=deno'
import {
  requireAdmin, auditLog, jsonResponse, corsHeaders, AdminAuthError,
  isTargetPlatformAdmin, isValidUuid, isValidEmail,
} from '../_shared/admin-auth.ts'
import { reconcileConnectedInstances } from '../_shared/wa-connection-check.ts'
import { WHATSAPP_CAMPAIGN_LIMITS, disableExcessFlows, disableExcessOfficialAutomations, disableExcessWhatsappInstances } from '../_shared/plan-limits.ts'
import { logError } from '../_shared/log-error.ts'
import { registerMetaWebhook } from '../_shared/meta-webhook-register.ts'
import { PERMISSION_KEYS, type PermissionKey } from '../_shared/permissions.ts'

const EVO_URL = (Deno.env.get('EVOLUTION_API_URL') ?? 'https://api-evolution-api.d1bqam.easypanel.host').replace(/\/$/, '')
const EVO_KEY = Deno.env.get('EVOLUTION_API_KEY') ?? ''

const PLAN_DEFAULT_LIMITS: Record<string, number> = {
  basico:   200,
  inicial:  450,
  pro:      1300,
  business: 15000,
}

interface Payload {
  action: string
  payload?: Record<string, unknown>
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req)

  // Garante que TODA resposta — incluindo erros de sub-funções que não têm
  // acesso a `req` — carregue os headers CORS corretos. Sem isso, qualquer
  // path de erro retorna sem Access-Control-Allow-Origin e o browser bloqueia.
  const withCors = (r: Response): Response => {
    const h = new Headers(r.headers)
    for (const [k, v] of Object.entries(cors)) h.set(k, v)
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h })
  }

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: cors })
  }
  if (req.method !== 'POST') {
    return withCors(jsonResponse({ error: 'Método não permitido' }, 405))
  }

  let ctx
  try {
    ctx = await requireAdmin(req)
  } catch (e) {
    if (e instanceof AdminAuthError) return withCors(jsonResponse({ error: e.message }, e.status))
    console.error('[admin-actions] auth error:', e)
    return withCors(jsonResponse({ error: 'Erro de autenticação' }, 500))
  }

  // Rate limit: 60 ações por admin por minuto — generoso o bastante pra
  // trabalho legítimo em lote (ex.: desconectar várias instâncias seguidas),
  // mas barra abuso automatizado/script contra este endpoint único que
  // centraliza TODA mutação do painel SuperAdmin.
  const { data: rateOk } = await ctx.adminClient.rpc('check_rate_limit', {
    p_key: `admin-actions:${ctx.adminId}`,
    p_max: 60,
    p_window_seconds: 60,
  })
  if (rateOk === false) {
    return withCors(jsonResponse({ error: 'Limite de 60 ações por minuto atingido. Aguarde um momento.' }, 429))
  }

  let body: Payload
  try {
    body = await req.json()
  } catch {
    return withCors(jsonResponse({ error: 'JSON inválido' }, 400))
  }

  const { action, payload = {} } = body
  if (!action || typeof action !== 'string') {
    return withCors(jsonResponse({ error: 'Campo "action" obrigatório' }, 400))
  }

  try {
    switch (action) {
      case 'update_org_plan':         return withCors(await updateOrgPlan(ctx, payload))
      case 'update_org_leads':        return withCors(await updateOrgLeads(ctx, payload))
      case 'grant_extra_leads':       return withCors(await grantExtraLeads(ctx, payload))
      case 'revoke_extra_leads':      return withCors(await revokeExtraLeads(ctx, payload))
      case 'update_org_storage_cap':  return withCors(await updateOrgStorageCap(ctx, payload))
      case 'update_org_resource_limits': return withCors(await updateOrgResourceLimits(ctx, payload))
      case 'recount_leads_stored':    return withCors(await recountLeadsStored(ctx, payload))
      case 'create_user_org':         return withCors(await createUserOrg(ctx, payload))
      case 'suspend_org':             return withCors(await suspendOrg(ctx, payload))
      case 'unsuspend_org':           return withCors(await unsuspendOrg(ctx, payload))
      case 'set_official_whatsapp_blocked': return withCors(await setOfficialWhatsAppBlocked(ctx, payload))
      case 'grant_admin':             return withCors(await grantAdmin(ctx, payload))
      case 'revoke_admin':            return withCors(await revokeAdmin(ctx, payload))
      case 'rename_org':              return withCors(await renameOrg(ctx, payload))
      case 'reset_org_leads_cycle':   return withCors(await resetOrgLeadsCycle(ctx, payload))
      case 'delete_org':              return withCors(await deleteOrg(ctx, payload))
      case 'update_user_profile':     return withCors(await updateUserProfile(ctx, payload))
      case 'reset_user_password':     return withCors(await resetUserPassword(ctx, payload))
      case 'delete_user':             return withCors(await deleteUser(ctx, payload))
      case 'create_org_member':       return withCors(await createOrgMember(ctx, payload))
      case 'transfer_member':         return withCors(await transferMember(ctx, payload))
      // ── Novas ações admin ────────────────────────────────────────────────────
      case 'extend_grace_period':     return withCors(await extendGracePeriod(ctx, payload))
      case 'reset_ai_quota':          return withCors(await resetAiQuota(ctx, payload))
      case 'grant_extra_ai_qualifications': return withCors(await grantExtraAiQualifications(ctx, payload))
      case 'revoke_extra_ai_qualifications': return withCors(await revokeExtraAiQualifications(ctx, payload))
      case 'disconnect_wa_instances': return withCors(await disconnectWaInstances(ctx, payload))
      case 'grant_trial':             return withCors(await grantTrial(ctx, payload))
      case 'set_wa_warmup_level':     return withCors(await setWaWarmupLevel(ctx, payload))
      case 'set_wa_risk_profile':     return withCors(await setWaRiskProfile(ctx, payload))
      case 'clear_wa_throttle':       return withCors(await clearWaThrottle(ctx, payload))
      case 'force_recheck_wa_connection': return withCors(await forceRecheckWaConnection(ctx, payload))
      case 'reconcile_meta_webhook':   return withCors(await reconcileMetaWebhook(ctx, payload))
      case 'get_wa_instance_health':  return withCors(await getWaInstanceHealth(ctx, payload))
      case 'get_wa_instance_events':  return withCors(await getWaInstanceEvents(ctx, payload))
      case 'get_wa_ip_pool_status':   return withCors(await getWaIpPoolStatus(ctx, payload))
      case 'adjust_whatsapp_campaign_limit': return withCors(await adjustWhatsappCampaignLimit(ctx, payload))
      case 'reset_whatsapp_campaign_quota':  return withCors(await resetWhatsappCampaignQuota(ctx, payload))
      case 'grant_refund_exception':         return withCors(await grantRefundException(ctx, payload))
      // Ações de leitura cross-org (sem audit log — somente consulta via service_role)
      case 'get_org_stats':             return withCors(await getOrgStats(ctx, payload))
      case 'list_org_users_with_email': return withCors(await listOrgUsersWithEmail(ctx, payload))
      case 'list_all_users_with_email': return withCors(await listAllUsersWithEmail(ctx))
      case 'get_org_wa_instances':      return withCors(await getOrgWaInstances(ctx, payload))
      case 'get_org_email_configs':     return withCors(await getOrgEmailConfigs(ctx, payload))
      case 'get_org_audit_log':         return withCors(await getOrgAuditLog(ctx, payload))
      case 'get_org_ai_quota':          return withCors(await getOrgAiQuota(ctx, payload))
      case 'get_org_refund_history':    return withCors(await getOrgRefundHistory(ctx, payload))
      // Fase 10 do plano mestre do servidor MCP (2026-10-21): visao do superadmin sobre
      // tokens de API/webhooks/conexoes MCP, nunca mostrada antes no painel.
      case 'get_org_api_integrations':    return withCors(await getOrgApiIntegrations(ctx, payload))
      case 'admin_revoke_connection':      return withCors(await adminRevokeConnection(ctx, payload))
      case 'admin_disable_webhook_endpoint': return withCors(await adminDisableWebhookEndpoint(ctx, payload))
      case 'admin_set_org_mcp_enabled':    return withCors(await adminSetOrgMcpEnabled(ctx, payload))
      default:
        return withCors(jsonResponse({ error: `Action desconhecida: ${action}` }, 400))
    }
  } catch (e) {
    // Erros do PostgREST/Supabase (PostgrestError) são objetos simples com
    // .message, não `instanceof Error` — sem este fallback, todo erro de
    // coluna/tabela inválida virava "Erro interno" genérico, mascarando a
    // causa real tanto no toast quanto no console.error abaixo.
    const msg = e instanceof Error
      ? e.message
      : (typeof e === 'object' && e !== null && 'message' in e && typeof (e as { message: unknown }).message === 'string')
        ? (e as { message: string }).message
        : 'Erro interno'
    await logError(ctx.adminClient, { functionName: 'admin-actions', error: e, context: { action } })
    console.error(`[admin-actions] ${action} erro:`, e)
    return withCors(jsonResponse({ error: msg }, 500))
  }
})

// ─── Handlers ────────────────────────────────────────────────────────────────

async function updateOrgPlan(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId   = p.org_id
  const newPlan = String(p.plan ?? '')
  if (!['basico', 'inicial', 'pro', 'business'].includes(newPlan)) {
    return jsonResponse({ error: 'plan inválido' }, 400)
  }

  const { data: before, error: bErr } = await ctx.adminClient
    .from('organizations').select('id, name, plan, leads_limit').eq('id', orgId).maybeSingle()
  if (bErr || !before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  // Achado CRÍTICO 2026-09-04 (Fase 2 da mega-auditoria): esta action
  // sobrescrevia organizations.plan/leads_limit/whatsapp_campaign_limit e
  // subscriptions.plan incondicionalmente, mesmo quando a org tem uma
  // assinatura Stripe REAL ativa. O stripe-webhook deriva o plano a partir
  // do price_id real do Stripe (não do banco) em toda renovação/evento
  // (invoice.payment_succeeded, customer.subscription.updated) e sobrescreve
  // as duas tabelas de volta, sem checar se foi alterado manualmente —
  // "admin dá desconto/upgrade de cortesia, sistema desfaz sozinho até 30
  // dias depois, sem log nem aviso". Mesmo guard que grantTrial já usa
  // (Fase 28.3/Ultimate Code Review): bloqueia de vez pra assinatura Stripe
  // real, direcionando pro caminho durável correto.
  const { data: prevSubForGuard } = await ctx.adminClient
    .from('subscriptions').select('status, stripe_subscription_id').eq('org_id', orgId).maybeSingle()
  if (
    prevSubForGuard?.stripe_subscription_id &&
    !prevSubForGuard.stripe_subscription_id.startsWith('admin_trial_') &&
    !prevSubForGuard.stripe_subscription_id.startsWith('admin_grant_')
  ) {
    return jsonResponse({
      error: 'Org com assinatura Stripe real (status atual: ' + (prevSubForGuard?.status ?? 'desconhecido') + '). '
        + 'Mudar o plano aqui seria revertido silenciosamente na próxima renovação/evento do Stripe. '
        + 'Para dar cota extra sem mexer na assinatura, use "Conceder leads/qualificações extra" (não é revertido pelo webhook). '
        + 'Para mudar o plano de verdade, altere via Stripe/portal do cliente.',
    }, 409)
  }

  const reason = String(p.reason ?? '')
  if (reason.length < 5) return jsonResponse({ error: 'reason obrigatório (min 5 chars)' }, 400)

  // leads_limit explícito vence; senão usa default do plano
  const newLimit = typeof p.leads_limit === 'number' && p.leads_limit > 0
    ? Math.floor(p.leads_limit)
    : PLAN_DEFAULT_LIMITS[newPlan]

  // Fase 28.4: sincroniza whatsapp_campaign_limit e desativa flows excedentes
  // junto com o downgrade manual — o caminho via Stripe (stripe-webhook) já
  // fazia as duas coisas; esta action só tocava `organizations`, deixando
  // cota de WhatsApp e flows do plano antigo ativos indefinidamente.
  const { data: after, error: uErr } = await ctx.adminClient
    .from('organizations')
    .update({ plan: newPlan, leads_limit: newLimit, whatsapp_campaign_limit: WHATSAPP_CAMPAIGN_LIMITS[newPlan] ?? 0 })
    .eq('id', orgId)
    .select('id, name, plan, leads_limit')
    .single()
  if (uErr) throw uErr

  await disableExcessFlows(ctx.adminClient, String(orgId), newPlan)
  await disableExcessOfficialAutomations(ctx.adminClient, String(orgId), newPlan)
  await disableExcessWhatsappInstances(ctx.adminClient, String(orgId), newPlan)

  // Atualiza a subscription para refletir o plano e desbloquear o acesso (sem mexer em Stripe).
  // Usa check-then-update-or-insert porque UPDATE silencioso não cria linha quando não existe.
  const { data: existingSub } = await ctx.adminClient
    .from('subscriptions').select('id, stripe_subscription_id').eq('org_id', orgId).maybeSingle()

  let subErr: { message: string } | null = null
  if (existingSub) {
    // Ultimate Code Review 5.9: forçar status='active' incondicionalmente
    // sobrescrevia o status REAL de uma assinatura Stripe genuína (ex.:
    // 'past_due'/'canceled' vindo de webhook) — um admin só trocando o
    // plano/limite de uma org já preservava acesso mesmo sem pagamento em
    // dia, até o próximo evento do Stripe corrigir (se é que corrigia). Só
    // força 'active' quando a assinatura já é admin-gerenciada (sentinel
    // admin_trial_*/admin_grant_* ou sem stripe_subscription_id nenhum) —
    // pra uma assinatura Stripe real, o status continua sendo domínio do
    // webhook, não desta action. O guard acima já bloqueou o caso de
    // subscription Stripe real antes de chegar aqui, então isAdminManaged
    // é sempre true neste ponto — mantido como defesa em profundidade.
    const isAdminManaged = !existingSub.stripe_subscription_id
      || existingSub.stripe_subscription_id.startsWith('admin_trial_')
      || existingSub.stripe_subscription_id.startsWith('admin_grant_')
    const { error } = await ctx.adminClient
      .from('subscriptions')
      .update(isAdminManaged ? { plan: newPlan, status: 'active' } : { plan: newPlan })
      .eq('org_id', orgId)
    subErr = error ?? null
  } else {
    // Org não tem subscription — cria com sentinel admin_grant para manter consistência com createUserOrg
    const { error } = await ctx.adminClient
      .from('subscriptions')
      .insert({
        org_id: String(orgId),
        plan: newPlan,
        status: 'active',
        stripe_subscription_id: `admin_grant_${String(orgId).slice(0, 8)}`,
      })
    subErr = error ?? null
  }

  const auditId = await auditLog(ctx, {
    action: 'update_org_plan',
    target_org_id: orgId,
    before,
    after,
    metadata: { reason, ...(subErr ? { subscription_update_error: subErr.message } : {}) },
  })
  return jsonResponse({ ok: true, audit_id: auditId, after, subscription_warning: subErr?.message ?? null })
}

async function updateOrgLeads(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id
  const newLimit = Number(p.leads_limit)
  if (!Number.isFinite(newLimit) || newLimit < 0 || newLimit > 10_000_000) {
    return jsonResponse({ error: 'leads_limit inválido (0 a 10.000.000)' }, 400)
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

// Ultimate Code Review Fase 6 — cota extra manual, DISTINTA do limite mensal
// fixo (updateOrgLeads acima, que reseta todo ciclo). Espelha exatamente o
// top-up self-service pago (migration 034/stripe-webhook): soma em
// extra_leads, saldo persistente que só é consumido depois da cota do plano
// esgotar e nunca reseta sozinho. Usa a mesma RPC add_extra_leads com
// p_stripe_session_id=null (sem idempotência por sessão — não é compra).
async function grantExtraLeads(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = String(p.org_id)
  const amount = Number(p.amount)
  if (!Number.isInteger(amount) || amount < 1 || amount > 100_000) {
    return jsonResponse({ error: 'amount inválido (1 a 100.000)' }, 400)
  }
  const reason = String(p.reason ?? '')
  if (reason.length < 5) return jsonResponse({ error: 'reason obrigatório (min 5 chars)' }, 400)

  const { data: before, error: bErr } = await ctx.adminClient
    .from('organizations').select('id, name, extra_leads').eq('id', orgId).maybeSingle()
  if (bErr || !before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  // client_request_id (gerado uma vez pelo frontend por tentativa de
  // concessão, reenviado em retry) reusa a mesma chave de idempotência de
  // add_extra_leads que hoje só é usada por compras Stripe — sem isso, um
  // retry de rede depois de uma concessão manual já creditada dobra o valor.
  const clientRequestId = typeof p.client_request_id === 'string' && p.client_request_id.length > 0
    ? `admin_grant:${p.client_request_id}`
    : null

  const { data: newTotal, error: rpcErr } = await ctx.adminClient.rpc('add_extra_leads', {
    p_org_id: orgId,
    p_amount: amount,
    p_stripe_session_id: clientRequestId,
  })
  if (rpcErr) throw rpcErr

  const auditId = await auditLog(ctx, {
    action: 'grant_extra_leads',
    target_org_id: orgId,
    before: { extra_leads: before.extra_leads },
    after:  { extra_leads: newTotal },
    metadata: { reason, amount },
  })
  return jsonResponse({ ok: true, extra_leads: newTotal, audit_id: auditId })
}

// Contrapartida de grantExtraLeads — corrige uma concessão manual feita por
// engano. Usa deduct_extra_leads (migration 112, já usada pelo reembolso de
// topup no stripe-webhook), que satura em 0 em vez de ir negativo.
async function revokeExtraLeads(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = String(p.org_id)
  const amount = Number(p.amount)
  if (!Number.isInteger(amount) || amount < 1 || amount > 100_000) {
    return jsonResponse({ error: 'amount inválido (1 a 100.000)' }, 400)
  }
  const reason = String(p.reason ?? '')
  if (reason.length < 5) return jsonResponse({ error: 'reason obrigatório (min 5 chars)' }, 400)

  const { data: before, error: bErr } = await ctx.adminClient
    .from('organizations').select('id, name, extra_leads').eq('id', orgId).maybeSingle()
  if (bErr || !before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  // Achado HIGH da auditoria 2026-10-02: diferente de grantExtraLeads (que já
  // usa client_request_id como chave de idempotência em add_extra_leads),
  // revokeExtraLeads nunca repassava essa chave -- um retry manual (timeout,
  // resposta perdida) deduzia o valor 2x. Prefixo 'admin_revoke:' distinto
  // de 'admin_grant:' pra nunca colidir no mesmo namespace de evento.
  const clientRequestId = typeof p.client_request_id === 'string' && p.client_request_id.length > 0
    ? `admin_revoke:${p.client_request_id}`
    : null

  const { error: rpcErr } = await ctx.adminClient.rpc('deduct_extra_leads', {
    p_org_id: orgId,
    p_amount: amount,
    p_idempotency_key: clientRequestId,
  })
  if (rpcErr) throw rpcErr

  const { data: after } = await ctx.adminClient
    .from('organizations').select('extra_leads').eq('id', orgId).maybeSingle()

  const auditId = await auditLog(ctx, {
    action: 'revoke_extra_leads',
    target_org_id: orgId,
    before: { extra_leads: before.extra_leads },
    after:  { extra_leads: after?.extra_leads ?? null },
    metadata: { reason, amount },
  })
  return jsonResponse({ ok: true, extra_leads: after?.extra_leads ?? null, audit_id: auditId })
}

// Fase 5 — capacidade da base (eixo distinto de leads_limit/leads_used, nunca
// reseta). null = ilimitado, deliberadamente nunca 0 por acidente: exige que o
// admin mande explicitamente `unlimited: true` pra zerar o teto.
async function updateOrgStorageCap(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id

  let newCap: number | null
  if (p.unlimited === true) {
    newCap = null
  } else {
    const n = Number(p.leads_storage_cap)
    if (!Number.isFinite(n) || n < 0 || n > 10_000_000) {
      return jsonResponse({ error: 'leads_storage_cap inválido (0 a 10.000.000, ou unlimited: true)' }, 400)
    }
    newCap = Math.floor(n)
  }

  const { data: before, error: bErr } = await ctx.adminClient
    .from('organizations').select('id, name, leads_storage_cap, leads_stored').eq('id', orgId).maybeSingle()
  if (bErr || !before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  const { data: after, error: uErr } = await ctx.adminClient
    .from('organizations')
    .update({ leads_storage_cap: newCap })
    .eq('id', orgId)
    .select('id, name, leads_storage_cap, leads_stored')
    .single()
  if (uErr) throw uErr

  const auditId = await auditLog(ctx, {
    action: 'update_org_storage_cap',
    target_org_id: orgId,
    before,
    after,
  })
  return jsonResponse({ ok: true, audit_id: auditId, after })
}

// Migration 536: os 8 recursos hoje fixos em plan_resource_limit() viram
// configuráveis por org (plano Business "sob medida", pedido do usuário
// 2026-09-30). Mesmo esqueleto de updateOrgStorageCap acima -- só aplica
// se a org estiver em 'business' no momento da chamada, pra não deixar
// override "adormecido" numa org em outro plano (o trigger de troca de
// plano, _sync_leads_storage_cap, já zera os overrides ao SAIR do plano
// em que foram definidos -- ver migration 536).
const RESOURCE_COLUMNS: Record<string, string> = {
  email_configs: 'email_configs_limit',
  whatsapp_instances: 'whatsapp_instances_limit',
  flow_automations: 'flow_automations_limit',
  triggers: 'triggers_limit',
  radar_monitors: 'radar_monitors_limit',
  campaign_schedules: 'campaign_schedules_limit',
  whatsapp_templates: 'whatsapp_templates_limit',
  official_automations: 'official_automations_limit',
}

async function updateOrgResourceLimits(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id
  const overrides = p.overrides as Record<string, unknown> | undefined
  if (!overrides || typeof overrides !== 'object') {
    return jsonResponse({ error: 'overrides é obrigatório (objeto {recurso: numero|null})' }, 400)
  }

  const { data: before, error: bErr } = await ctx.adminClient
    .from('organizations')
    .select('id, name, plan, email_configs_limit, whatsapp_instances_limit, flow_automations_limit, triggers_limit, radar_monitors_limit, campaign_schedules_limit, whatsapp_templates_limit, official_automations_limit')
    .eq('id', orgId)
    .maybeSingle()
  if (bErr || !before) return jsonResponse({ error: 'Org não encontrada' }, 404)
  if (before.plan !== 'business') {
    return jsonResponse({ error: `Limites customizados só se aplicam a orgs no plano Business (esta org está em "${before.plan}").` }, 409)
  }

  const update: Record<string, number | null> = {}
  for (const [resource, column] of Object.entries(RESOURCE_COLUMNS)) {
    if (!(resource in overrides)) continue
    const raw = overrides[resource]
    if (raw === null) {
      update[column] = null
      continue
    }
    const n = Number(raw)
    if (!Number.isFinite(n) || n < 0 || n > 1_000_000) {
      return jsonResponse({ error: `${resource}: valor inválido (0 a 1.000.000, ou null pra voltar ao padrão do plano)` }, 400)
    }
    update[column] = Math.floor(n)
  }
  if (Object.keys(update).length === 0) {
    return jsonResponse({ error: 'Nenhum recurso reconhecido em overrides' }, 400)
  }

  const { data: after, error: uErr } = await ctx.adminClient
    .from('organizations')
    .update(update)
    .eq('id', orgId)
    .select('id, name, plan, email_configs_limit, whatsapp_instances_limit, flow_automations_limit, triggers_limit, radar_monitors_limit, campaign_schedules_limit, whatsapp_templates_limit, official_automations_limit')
    .single()
  if (uErr) throw uErr

  const auditId = await auditLog(ctx, {
    action: 'update_org_resource_limits',
    target_org_id: orgId,
    before,
    after,
  })
  return jsonResponse({ ok: true, audit_id: auditId, after })
}

// Recontagem manual do contador leads_stored (repara drift). Chama a mesma
// função SECURITY DEFINER usada pelo cron noturno (migration 293/294) — é
// full-table (todas as orgs), então é seguro rodar via admin a qualquer momento.
async function recountLeadsStored(ctx: Awaited<ReturnType<typeof requireAdmin>>, _p: Record<string, unknown>) {
  const { error } = await ctx.adminClient.rpc('recount_leads_stored_all')
  if (error) throw error
  const auditId = await auditLog(ctx, {
    action: 'recount_leads_stored',
    metadata: { triggered_by: 'admin_manual' },
  })
  return jsonResponse({ ok: true, audit_id: auditId })
}

async function createUserOrg(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  const emailRaw  = String(p.email ?? '').trim().toLowerCase()
  const password  = String(p.password ?? '')
  const userName  = String(p.user_name ?? '').trim() || emailRaw.split('@')[0]
  const orgName   = String(p.org_name ?? '').trim() || `${userName}'s Org`
  const plan      = String(p.plan ?? 'inicial')
  const leadsLimit = typeof p.leads_limit === 'number' && p.leads_limit > 0
    ? Math.floor(p.leads_limit)
    : PLAN_DEFAULT_LIMITS[plan] ?? 2500

  if (!isValidEmail(emailRaw)) return jsonResponse({ error: 'Email inválido' }, 400)
  if (password.length < 8 || password.length > 128) {
    return jsonResponse({ error: 'Senha deve ter entre 8 e 128 caracteres' }, 400)
  }
  if (userName.length > 80) return jsonResponse({ error: 'Nome muito longo (máx 80)' }, 400)
  if (orgName.length > 80) return jsonResponse({ error: 'Nome da org muito longo (máx 80)' }, 400)
  if (!['basico', 'inicial', 'pro', 'business'].includes(plan)) return jsonResponse({ error: 'plan inválido' }, 400)
  if (leadsLimit > 10_000_000) return jsonResponse({ error: 'leads_limit excessivo' }, 400)
  const email = emailRaw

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

  // Achado MÉDIO 2026-09-04 (Fase 2 da mega-auditoria): nenhum dos 3 updates
  // abaixo checava {error} -- se qualquer um falhasse (constraint, timeout
  // transitório), a função seguia em frente e retornava sucesso mesmo com a
  // org ficando com o plano padrão do trigger, ou a subscription sem virar
  // active/sentinel admin_grant_*. createOrgMember (ação irmã) já verifica
  // erro explicitamente -- alinha o mesmo padrão aqui.
  const stepErrors: string[] = []

  // Atualiza org com nome customizado + plano + limite
  const { error: orgUpdErr } = await ctx.adminClient
    .from('organizations')
    .update({ name: orgName, plan, leads_limit: leadsLimit })
    .eq('id', orgId)
  if (orgUpdErr) stepErrors.push(`organizations: ${orgUpdErr.message}`)

  // Atualiza profile com nome
  const { error: profileUpdErr } = await ctx.adminClient
    .from('profiles')
    .update({ name: userName })
    .eq('id', newUserId)
  if (profileUpdErr) stepErrors.push(`profiles: ${profileUpdErr.message}`)

  // Marca subscription como active (admin grant) e seta plano correto
  const { error: subUpdErr } = await ctx.adminClient
    .from('subscriptions')
    .update({
      plan,
      status: 'active',
      stripe_subscription_id: `admin_grant_${newUserId.slice(0, 8)}`,
    })
    .eq('org_id', orgId)
  if (subUpdErr) stepErrors.push(`subscriptions: ${subUpdErr.message}`)

  const auditId = await auditLog(ctx, {
    action: 'create_user_org',
    target_org_id: orgId,
    target_user_id: newUserId,
    after: { email, user_name: userName, org_name: orgName, plan, leads_limit: leadsLimit },
    metadata: stepErrors.length > 0 ? { step_errors: stepErrors } : undefined,
  })

  if (stepErrors.length > 0) {
    return jsonResponse({
      ok: false,
      audit_id: auditId,
      org_id: orgId,
      user_id: newUserId,
      error: `Usuário e org criados, mas ${stepErrors.length} ajuste(s) falharam — confira manualmente: ${stepErrors.join('; ')}`,
    }, 207)
  }

  return jsonResponse({
    ok: true,
    audit_id: auditId,
    user_id: newUserId,
    org_id: orgId,
  })
}

// Mesmo padrao usado em stripe-webhook/delete-account: chamada
// server-to-server via X-Internal-Token, fire-and-forget (nao bloqueia
// a resposta da action esperando o SMTP).
async function sendTransactionalEmail(type: string, payload: Record<string, unknown>): Promise<void> {
  const url = Deno.env.get('SUPABASE_URL')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const internalToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  try {
    const res = await fetch(`${url}/functions/v1/send-transactional-email`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${serviceKey}`,
        'X-Internal-Token': internalToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ type, ...payload }),
    })
    if (!res.ok) {
      const txt = await res.text().catch(() => '')
      console.error(`[admin-actions] email ${type} falhou: HTTP ${res.status} ${txt}`)
    }
  } catch (e) {
    console.error(`[admin-actions] email ${type} erro:`, e)
  }
}

async function suspendOrg(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId  = p.org_id
  const reason = (String(p.reason ?? '').trim() || 'Suspensa por administrador').slice(0, 500)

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

  // Ultimate Code Review 5.2: suspender a org não parava campanhas já em
  // andamento/agendadas — send-whatsapp/send-email agora bloqueiam o envio
  // real (mesma checagem de assinatura vale pra chamadas de cron), mas sem
  // isto a campanha ficava reagendando o próprio dispatch a cada 5 min pra
  // sempre, sem nunca parar nem avisar o dono do motivo. pause_reason
  // dedicado ('org_suspended', migration 371) garante que as rotinas de
  // auto-resume (que só tratam 'rate_limit'/'daily_limit') nunca reativem
  // isso sozinhas — só uma ação explícita do dono depois de desuspender.
  const { data: pausedCampaigns } = await ctx.adminClient
    .from('campaigns')
    .update({ status: 'pausada', pause_reason: 'org_suspended' })
    .eq('org_id', orgId)
    .in('status', ['enviando', 'agendada'])
    .select('id')

  const auditId = await auditLog(ctx, {
    action: 'suspend_org',
    target_org_id: orgId,
    before, after,
    metadata: { reason, campaigns_paused: (pausedCampaigns ?? []).length },
  })

  // Fire-and-forget: nao bloqueia a resposta da action esperando o SMTP.
  sendTransactionalEmail('account_suspended', { org_id: orgId, reason })

  return jsonResponse({ ok: true, audit_id: auditId, after, campaigns_paused: (pausedCampaigns ?? []).length })
}

async function unsuspendOrg(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id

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

// Bloco E (kill-switch administrativo, Task 5 do plano
// docs/superpowers/plans/2026-09-20-whatsapp-oficial-bloco-e-qualidade-custo.md):
// diferente de suspendOrg, isto NÃO tira o acesso da org ao app inteiro --
// só bloqueia envio via provider=meta_official (organizations.official_whatsapp_blocked,
// migration 522). Necessário porque o app da Meta é Tech Provider único
// compartilhado por TODOS os clientes -- abuso de 1 cliente (spam, opt-in
// fraudulento) pode arriscar a aprovação/qualidade do app inteiro, e o
// admin precisa de um jeito de cortar só esse canal sem suspender a org.
// checkOfficialWhatsAppEligibility (_shared/whatsapp/eligibility.ts) lê essa
// mesma coluna a cada envio nos 3 motores (Task 6).
async function setOfficialWhatsAppBlocked(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id
  const blocked = p.blocked === true
  const reason = blocked
    ? (String(p.reason ?? '').trim() || 'Bloqueado por administrador').slice(0, 500)
    : null

  const { data: before } = await ctx.adminClient
    .from('organizations')
    .select('id, name, official_whatsapp_blocked, official_whatsapp_blocked_reason')
    .eq('id', orgId)
    .maybeSingle()
  if (!before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  const { data: after, error } = await ctx.adminClient
    .from('organizations')
    .update({
      official_whatsapp_blocked: blocked,
      official_whatsapp_blocked_reason: reason,
      official_whatsapp_blocked_at: blocked ? new Date().toISOString() : null,
    })
    .eq('id', orgId)
    .select('id, name, official_whatsapp_blocked, official_whatsapp_blocked_reason, official_whatsapp_blocked_at')
    .single()
  if (error) throw error

  // Uma única action de audit log (igual à action do dispatcher) pros dois
  // sentidos (bloquear/desbloquear) -- mesmo padrão de set_wa_risk_profile/
  // set_wa_warmup_level, que também usam 1 action pra várias transições e
  // dependem do before/after pra mostrar a mudança real, em vez do padrão
  // grant_admin/revoke_admin (2 actions distintas p/ 2 dispatcher cases).
  const auditId = await auditLog(ctx, {
    action: 'set_official_whatsapp_blocked',
    target_org_id: orgId,
    before, after,
  })

  return jsonResponse({ ok: true, audit_id: auditId, after })
}

// Achado MÉDIO 2026-09-04 (Fase 2 da mega-auditoria): grant_admin/revoke_admin
// — a ação mais sensível do painel (concede/revoga o privilégio mais alto do
// sistema) — nunca avisava os OUTROS admins. Uma sessão comprometida podia
// conceder acesso admin pra uma conta própria (backdoor) sem que ninguém mais
// soubesse até uma revisão manual do audit log. Best-effort (fire-and-forget,
// nunca bloqueia a ação em si nem falha se o e-mail não sair).
async function notifyOtherAdmins(
  ctx: Awaited<ReturnType<typeof requireAdmin>>,
  action: 'granted' | 'revoked',
  targetEmail: string,
  notes: string | null,
) {
  try {
    const { data: otherAdmins } = await ctx.adminClient
      .from('platform_admins').select('user_id').neq('user_id', ctx.adminId)
    for (const admin of otherAdmins ?? []) {
      const { data: { user: adminUser } } = await ctx.adminClient.auth.admin.getUserById(admin.user_id)
      if (!adminUser?.email) continue
      sendTransactionalEmail('platform_admin_change', {
        to_email: adminUser.email,
        user_name: adminUser.email.split('@')[0],
        admin_change_action: action,
        target_email: targetEmail,
        actor_email: ctx.adminEmail,
        notes,
      })
    }
  } catch (e) {
    console.error('[admin-actions] notifyOtherAdmins falhou:', e)
  }
}

async function grantAdmin(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.user_id)) return jsonResponse({ error: 'user_id inválido (esperado UUID)' }, 400)
  const userId = p.user_id
  const notes  = typeof p.notes === 'string' ? p.notes.slice(0, 500) : null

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
  if (user.email) notifyOtherAdmins(ctx, 'granted', user.email, notes)
  return jsonResponse({ ok: true, audit_id: auditId })
}

async function revokeAdmin(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.user_id)) return jsonResponse({ error: 'user_id inválido (esperado UUID)' }, 400)
  const userId = p.user_id
  if (userId === ctx.adminId) {
    return jsonResponse({ error: 'Não pode revogar seu próprio acesso admin — peça a outro admin' }, 400)
  }

  const { data: { user } } = await ctx.adminClient.auth.admin.getUserById(userId)

  // RPC atômica: usa advisory_xact_lock pra serializar checks de "último admin",
  // evitando race condition se 2 admins clicam revoke simultaneamente.
  const { data, error } = await ctx.adminClient.rpc('revoke_platform_admin', { p_user_id: userId })
  if (error) {
    // O raise exception da função vem como erro normal com check_violation
    return jsonResponse({ error: error.message }, 400)
  }
  if (data !== true) {
    return jsonResponse({ error: 'Usuário não era platform admin' }, 404)
  }

  const auditId = await auditLog(ctx, {
    action: 'revoke_admin',
    target_user_id: userId,
    before: { email: user?.email },
  })
  if (user?.email) notifyOtherAdmins(ctx, 'revoked', user.email, null)
  return jsonResponse({ ok: true, audit_id: auditId })
}

async function renameOrg(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId   = p.org_id
  const newName = String(p.name ?? '').trim()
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
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id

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

// Ajusta o limite de campanhas de WhatsApp por ciclo da org (migration 279).
// Espelha updateOrgLeads — mesmo padrão de validação/audit log.
async function adjustWhatsappCampaignLimit(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id
  const newLimit = Number(p.whatsapp_campaign_limit)
  if (!Number.isFinite(newLimit) || newLimit < 0 || newLimit > 100_000) {
    return jsonResponse({ error: 'whatsapp_campaign_limit inválido (0 a 100.000)' }, 400)
  }

  const { data: before, error: bErr } = await ctx.adminClient
    .from('organizations').select('id, name, whatsapp_campaign_limit, whatsapp_campaigns_used').eq('id', orgId).maybeSingle()
  if (bErr || !before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  const { data: after, error: uErr } = await ctx.adminClient
    .from('organizations')
    .update({ whatsapp_campaign_limit: Math.floor(newLimit) })
    .eq('id', orgId)
    .select('id, name, whatsapp_campaign_limit, whatsapp_campaigns_used')
    .single()
  if (uErr) throw uErr

  const auditId = await auditLog(ctx, {
    action: 'adjust_whatsapp_campaign_limit',
    target_org_id: orgId,
    before,
    after,
  })
  return jsonResponse({ ok: true, audit_id: auditId, after })
}

// Zera o contador de campanhas WhatsApp usadas no ciclo e reinicia o ciclo
// agora. Espelha resetOrgLeadsCycle — mesmo padrão. NÃO toca em
// extra_whatsapp_campaigns (créditos comprados nunca resetam).
async function resetWhatsappCampaignQuota(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id

  const { data: before } = await ctx.adminClient
    .from('organizations').select('id, name, whatsapp_campaigns_used, whatsapp_campaign_cycle_start').eq('id', orgId).maybeSingle()
  if (!before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  const { data: after, error } = await ctx.adminClient
    .from('organizations')
    .update({
      whatsapp_campaigns_used: 0,
      whatsapp_campaign_cycle_start: new Date().toISOString(),
      wa_quota_notified_80: false,
      wa_quota_notified_100: false,
    })
    .eq('id', orgId)
    .select('id, name, whatsapp_campaigns_used, whatsapp_campaign_cycle_start')
    .single()
  if (error) throw error

  const auditId = await auditLog(ctx, { action: 'reset_whatsapp_campaign_quota', target_org_id: orgId, before, after })
  return jsonResponse({ ok: true, audit_id: auditId, after })
}

// Concede um "passe extra" de reembolso proporcional pra esta org — gesto de
// suporte manual. Incrementa refund_exceptions_granted (migration 280); a
// regra de reincidência em cancel-subscription passa a permitir
// 1 + refund_exceptions_granted reembolsos antes de tratar como reincidente.
async function grantRefundException(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id

  const { data: before, error: bErr } = await ctx.adminClient
    .from('organizations').select('id, name, refund_exceptions_granted').eq('id', orgId).maybeSingle()
  if (bErr || !before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  const { data: after, error: uErr } = await ctx.adminClient
    .from('organizations')
    .update({ refund_exceptions_granted: (before.refund_exceptions_granted ?? 0) + 1 })
    .eq('id', orgId)
    .select('id, name, refund_exceptions_granted')
    .single()
  if (uErr) throw uErr

  const auditId = await auditLog(ctx, { action: 'grant_refund_exception', target_org_id: orgId, before, after })
  return jsonResponse({ ok: true, audit_id: auditId, after })
}

async function deleteOrg(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id
  const confirmName = String(p.confirm_name ?? '').trim()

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

  // Ultimate Code Review 5.9: deleteOrg não cancelava a assinatura Stripe
  // nem desconectava as instâncias WhatsApp na Evolution API antes de
  // apagar tudo do nosso banco. Resultado: (a) um cliente com assinatura
  // Stripe real continuava sendo cobrado todo ciclo — sem login, sem org,
  // sem NENHUM jeito de cancelar sozinho; (b) a sessão WhatsApp ficava viva
  // na Evolution, potencialmente recebendo/enviando mensagens vinculadas a
  // uma org que não existe mais aqui. Mesmo padrão best-effort já usado em
  // manage-whatsapp-instance (não bloqueia a exclusão se a chamada externa falhar).
  const { data: subToCancel } = await ctx.adminClient
    .from('subscriptions').select('stripe_subscription_id, status').eq('org_id', orgId).maybeSingle()
  let stripeCancelResult: 'canceled' | 'skipped' | 'failed' = 'skipped'
  if (subToCancel?.stripe_subscription_id &&
      !subToCancel.stripe_subscription_id.startsWith('admin_trial_') &&
      !subToCancel.stripe_subscription_id.startsWith('admin_grant_') &&
      !['canceled', 'incomplete_expired'].includes(subToCancel.status ?? '')) {
    try {
      const stripeKey = Deno.env.get('STRIPE_SECRET_KEY')
      if (stripeKey) {
        const stripe = new Stripe(stripeKey, { apiVersion: '2024-11-20.acacia' })
        await stripe.subscriptions.cancel(subToCancel.stripe_subscription_id)
        stripeCancelResult = 'canceled'
      }
    } catch (stripeErr) {
      await logError(ctx.adminClient, { functionName: 'admin-actions', error: stripeErr, orgId, context: { action: 'delete_org' } })
      console.error('[admin-actions] deleteOrg: falha ao cancelar subscription no Stripe:', stripeErr)
      stripeCancelResult = 'failed'
    }
  }

  // Achado ALTO 2026-09-04 (Fase 2 da mega-auditoria): diferente de
  // suspendOrg (que já pausa campanhas 'enviando'/'agendada' antes de tirar
  // acesso, migration 371), deleteOrg nunca fazia isso -- um lote de
  // send-whatsapp já em voo no momento da exclusão continua usando seu
  // snapshot em memória, e as UPDATEs de retorno (sent_count, status de
  // recipient) simplesmente afetam 0 linhas depois do cascade apagar tudo,
  // sem erro nenhum -- mensagens reais podiam continuar saindo via Evolution/
  // SMTP pra leads de uma org que já não existe mais no banco. Mesmo padrão
  // de suspendOrg, aplicado aqui antes de qualquer cascade.
  await ctx.adminClient
    .from('campaigns')
    .update({ status: 'pausada', pause_reason: 'org_suspended' })
    .eq('org_id', orgId)
    .in('status', ['enviando', 'agendada'])

  const { data: instancesToLogout } = await ctx.adminClient
    .from('whatsapp_instances').select('instance_name').eq('org_id', orgId)
  const logoutResults = await Promise.allSettled(
    (instancesToLogout ?? []).map(inst =>
      fetch(`${EVO_URL}/instance/delete/${encodeURIComponent(inst.instance_name)}`, {
        method: 'DELETE',
        headers: { apikey: EVO_KEY },
      })
    )
  )
  const instancesLoggedOut = logoutResults.filter(r => r.status === 'fulfilled').length

  // Grava audit log ANTES da deleção — FK de target_org_id ainda existe.
  // Se gravado depois, a FK referencia um registro deletado → violação de FK → erro.
  const auditId = await auditLog(ctx, {
    action: 'delete_org',
    target_org_id: orgId,
    before,
    metadata: {
      planned_user_deletes: userIds.length,
      stripe_cancel_result: stripeCancelResult,
      instances_logout_attempted: (instancesToLogout ?? []).length,
      instances_logout_succeeded: instancesLoggedOut,
    },
  })

  // Achado MÉDIO 2026-09-04 (Fase 2 da mega-auditoria): deleteOrg nunca
  // avisava o titular por e-mail (diferente de suspendOrg/resetUserPassword,
  // que já notificam) — o dono da org descobria a exclusão só ao tentar
  // logar de novo. Captura o e-mail do owner AGORA (antes de qualquer
  // deleção) mas só ENVIA depois de confirmar que a exclusão realmente deu
  // certo — mandar antes seria avisar "sua conta foi excluída" mesmo se a
  // exclusão abortar por falha parcial (ver failedDeletes abaixo).
  const { data: ownerProfileForEmail } = await ctx.adminClient
    .from('profiles').select('id, name').eq('org_id', orgId).eq('role', 'owner').maybeSingle()
  let ownerEmailForDeletionNotice: string | null = null
  let ownerNameForDeletionNotice: string | null = null
  if (ownerProfileForEmail) {
    const { data: { user: ownerAuthUser } } = await ctx.adminClient.auth.admin.getUserById(ownerProfileForEmail.id)
    ownerEmailForDeletionNotice = ownerAuthUser?.email ?? null
    ownerNameForDeletionNotice = ownerProfileForEmail.name ?? null
  }

  // 1) Deletar auth.users PRIMEIRO — cascade limpa profile (profiles.id FK ON DELETE CASCADE).
  //    Paralelizado pra evitar timeout em orgs com muitos usuários.
  const deleteResults = await Promise.allSettled(
    userIds.map(uid => ctx.adminClient.auth.admin.deleteUser(uid))
  )
  const failedDeletes = deleteResults
    .map((r, i) => r.status === 'rejected' || (r.status === 'fulfilled' && r.value.error)
      ? userIds[i] : null)
    .filter((x): x is string => x !== null)

  // Achado ALTO 2026-09-04 (Fase 2 da mega-auditoria): antes, se algum
  // auth.admin.deleteUser() falhasse, o código seguia em frente e deletava
  // a org mesmo assim -- o cascade de organizations.id apagava o profile
  // dos usuários que NÃO tinham sido removidos de auth.users (profiles.org_id
  // ON DELETE CASCADE), deixando uma conta auth.users "fantasma": sem perfil,
  // sem org, mas ainda existente e capaz de autenticar (GoTrue não depende
  // de profiles). Agora aborta ANTES do DELETE se sobrou algum usuário não
  // removido -- o admin precisa resolver manualmente (reason comum: usuário
  // é o próprio auth.uid() da sessão atual, ou erro transitório) e tentar de
  // novo, em vez de a org sumir com uma conta órfã pra trás sem rastro.
  if (failedDeletes.length > 0) {
    return jsonResponse({
      ok: false,
      audit_id: auditId,
      error: `${failedDeletes.length} usuário(s) não puderam ser removidos — org NÃO foi deletada pra evitar contas órfãs. Resolva manualmente e tente excluir de novo.`,
      failed_user_deletes: failedDeletes.length,
    }, 500)
  }

  // 2) Deletar org explicitamente (cascade pra subscriptions, leads, campaigns, etc.)
  //    Todos os usuários já foram removidos com sucesso no passo 1; profiles
  //    já estão deletados (cascade de auth.users), cascade da org é idempotente.
  const { error: delErr } = await ctx.adminClient
    .from('organizations').delete().eq('id', orgId)
  if (delErr) {
    return jsonResponse({
      ok: false,
      audit_id: auditId,
      error: `Todos os usuários foram removidos, mas a org em si não pôde ser deletada: ${delErr.message}`,
    }, 500)
  }

  // Só agora, com a exclusão de fato confirmada, avisa o titular — to_email
  // explícito porque org_id/auth.users já não existem mais nesse ponto.
  if (ownerEmailForDeletionNotice) {
    sendTransactionalEmail('account_deletion', {
      org_id: orgId,
      to_email: ownerEmailForDeletionNotice,
      user_name: ownerNameForDeletionNotice ?? undefined,
    })
  }

  return jsonResponse({
    ok: true,
    audit_id: auditId,
    deleted_users: userIds.length - failedDeletes.length,
    failed_user_deletes: failedDeletes.length,
  })
}

async function updateUserProfile(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.user_id)) return jsonResponse({ error: 'user_id inválido (esperado UUID)' }, 400)
  const userId = p.user_id

  // Anti-lateral-movement: não permite editar perfil de outro platform admin
  // (revogar acesso admin antes, depois editar).
  if (userId !== ctx.adminId && await isTargetPlatformAdmin(ctx, userId)) {
    return jsonResponse({
      error: 'Alvo é um platform admin — revogue o acesso admin antes de editar o perfil',
    }, 403)
  }

  const { data: before } = await ctx.adminClient
    .from('profiles').select('id, name, role, org_id').eq('id', userId).maybeSingle()
  if (!before) return jsonResponse({ error: 'Usuário não encontrado' }, 404)

  const updates: Record<string, unknown> = {}
  if (typeof p.name === 'string') {
    const n = p.name.trim()
    if (n.length < 1 || n.length > 80) return jsonResponse({ error: 'Nome inválido (1-80 chars)' }, 400)
    if (/[<>]/.test(n)) return jsonResponse({ error: 'Nome contém caracteres inválidos' }, 400)
    updates.name = n
  }
  if (typeof p.role === 'string') {
    if (!['owner', 'admin', 'member'].includes(p.role)) return jsonResponse({ error: 'Role inválido' }, 400)
    // Ultimate Code Review Fase 28.1 (CRÍTICO): sem esta checagem, o painel
    // admin conseguia promover um segundo membro a 'owner' na mesma org —
    // quebrando a invariante "1 dono por org" que o resto do sistema protege
    // com unhas e dentes (update_member_role/182 proíbe explicitamente
    // conceder 'owner'; a migration 275 existiu só para reparar orgs que
    // ficaram sem dono nenhum). Promoção a owner só é aceita se o alvo já
    // for o único owner (no-op) ou se a org realmente não tiver nenhum.
    if (p.role === 'owner' && before.org_id) {
      const { data: existingOwner } = await ctx.adminClient
        .from('profiles').select('id').eq('org_id', before.org_id).eq('role', 'owner')
        .neq('id', userId).maybeSingle()
      if (existingOwner) {
        return jsonResponse({ error: 'Esta organização já tem um dono — rebaixe-o antes de promover outro usuário' }, 409)
      }
    }
    updates.role = p.role
  }
  if (Object.keys(updates).length === 0) {
    return jsonResponse({ error: 'Nada para atualizar' }, 400)
  }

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
  if (!isValidUuid(p.user_id)) return jsonResponse({ error: 'user_id inválido (esperado UUID)' }, 400)
  const userId = p.user_id
  const newPassword = String(p.new_password ?? '')
  if (newPassword.length < 8 || newPassword.length > 128) {
    return jsonResponse({ error: 'Senha deve ter entre 8 e 128 caracteres' }, 400)
  }
  // Ultimate Code Review 5.8: esta é a ação mais equivalente a um takeover de
  // conta que o painel oferece — motivo obrigatório, igual às outras ações
  // administrativas sensíveis (grantTrial etc.).
  const reason = String(p.reason ?? '').trim()
  if (!reason) return jsonResponse({ error: 'Informe o motivo da redefinição de senha' }, 400)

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

  // Ultimate Code Review 5.8: sem isto, uma sessão já aberta (refresh token
  // válido) continuava funcionando normalmente após a troca de senha — um
  // takeover silencioso não derrubava a vítima nem exigia novo login dela.
  const { error: revokeErr } = await ctx.adminClient.rpc('revoke_user_sessions', { p_user_id: userId })
  if (revokeErr) console.error('[admin-actions] falha ao revogar sessões após reset de senha:', revokeErr.message)

  // Audit NÃO grava senha — apenas que aconteceu
  const auditId = await auditLog(ctx, {
    action: 'reset_user_password',
    target_user_id: userId,
    metadata: { email: user.email, reason },
  })

  // Ultimate Code Review 5.8: notifica o titular — sem isto, a troca de senha
  // por um superadmin era completamente invisível pra quem foi afetado.
  const { data: targetProfile } = await ctx.adminClient
    .from('profiles').select('name').eq('id', userId).maybeSingle()
  sendTransactionalEmail('password_reset_by_admin', {
    to_email: user.email, user_name: targetProfile?.name ?? '', reason,
  })

  return jsonResponse({ ok: true, audit_id: auditId })
}

// ─── Ações de leitura (sem audit log) ────────────────────────────────────────

async function getOrgStats(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id as string

  const [leadsRes, campaignsRes] = await Promise.all([
    ctx.adminClient.from('leads')
      .select('created_at', { count: 'exact', head: false })
      .eq('org_id', orgId).order('created_at', { ascending: false }).limit(1),
    ctx.adminClient.from('campaigns')
      .select('created_at', { count: 'exact', head: false })
      .eq('org_id', orgId).order('created_at', { ascending: false }).limit(1),
  ])

  const leads_count = leadsRes.count ?? 0
  const campaigns_count = campaignsRes.count ?? 0
  const lastLead = (leadsRes.data as Array<{ created_at: string }>)?.[0]?.created_at ?? null
  const lastCampaign = (campaignsRes.data as Array<{ created_at: string }>)?.[0]?.created_at ?? null
  const last_activity = lastLead && lastCampaign
    ? (lastLead > lastCampaign ? lastLead : lastCampaign)
    : (lastLead ?? lastCampaign)

  // Cobertura de audit log consistente com getOrgRefundHistory/
  // listAllUsersWithEmail — achado MÉDIO da Fase 2 da mega-auditoria
  // (algumas leituras cross-org já logavam, outras não, sem critério).
  await auditLog(ctx, { action: 'get_org_stats', target_org_id: orgId })

  return jsonResponse({ leads_count, campaigns_count, last_activity })
}

async function listOrgUsersWithEmail(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId = p.org_id as string

  const { data: profiles, error } = await ctx.adminClient
    .from('profiles').select('id, name, role, created_at, org_id')
    .eq('org_id', orgId).order('created_at', { ascending: true })
  if (error) throw error

  const rows = (profiles ?? []) as Array<{ id: string; name: string; role: string; created_at: string; org_id: string }>
  const emailMap = new Map<string, string>()
  await Promise.all(rows.map(async (u) => {
    try {
      const { data: { user } } = await ctx.adminClient.auth.admin.getUserById(u.id)
      if (user?.email) emailMap.set(u.id, user.email)
    } catch { /* skip individual lookup failures */ }
  }))

  // Cobertura de audit log consistente — mesma classe de dado sensível
  // (e-mail/nome/role) que listAllUsersWithEmail já loga.
  await auditLog(ctx, { action: 'list_org_users_with_email', target_org_id: orgId })

  return jsonResponse({ data: rows.map(u => ({ ...u, email: emailMap.get(u.id) ?? null })) })
}

async function listAllUsersWithEmail(ctx: Awaited<ReturnType<typeof requireAdmin>>) {
  const { data: { users }, error } = await ctx.adminClient.auth.admin.listUsers({ page: 1, perPage: 1000 })
  if (error) throw error

  type AuthUser = { id: string; email?: string }
  const userIds = (users as AuthUser[]).map(u => u.id)
  if (userIds.length === 0) return jsonResponse({ data: [] })

  const { data: profiles } = await ctx.adminClient
    .from('profiles').select('id, name, role, org_id, created_at').in('id', userIds)

  type ProfileRow = { id: string; name: string; role: string; org_id: string; created_at: string }
  const profileMap = new Map<string, ProfileRow>(
    ((profiles ?? []) as ProfileRow[]).map(p => [p.id, p])
  )

  // Ultimate Code Review 5.7: dump de e-mail/nome/role/org de TODOS os
  // usuários da plataforma, cross-org — o mais sensível entre os "reads
  // sem audit". admin-read (removida na Fase 2.13) auditava a mesma ação;
  // admin-actions nunca tinha equivalente.
  await auditLog(ctx, { action: 'list_all_users_with_email', metadata: { count: userIds.length } })

  return jsonResponse({
    data: (users as AuthUser[]).map(u => ({
      id: u.id, email: u.email ?? null, ...(profileMap.get(u.id) ?? {}),
    })),
  })
}

async function getOrgWaInstances(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  const { data, error } = await ctx.adminClient
    .from('whatsapp_instances')
    // Fase 9.2 do plano Anti-ban v3: risk_profile/throttle_reason/throttle_until
    // pro painel admin renderizar a configuração completa do chip.
    // Bloco 7 (Fase 2): provider/webhook_registered/phone_number_id pra
    // diferenciar Meta de Evolution e habilitar reconciliação de webhook.
    .select('id, instance_name, phone_number, status, connected_at, created_at, risk_profile, throttle_reason, throttle_until, provider, webhook_registered, phone_number_id')
    .eq('org_id', p.org_id as string)
    .order('created_at', { ascending: true })
  if (error) throw error
  // Cobertura de audit log consistente com getOrgEmailConfigs (irmã direta
  // desta função, já loga) — achado MÉDIO da Fase 2 da mega-auditoria.
  await auditLog(ctx, { action: 'get_org_wa_instances', target_org_id: p.org_id as string })
  return jsonResponse({ data: data ?? [] })
}

async function getOrgEmailConfigs(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  const { data, error } = await ctx.adminClient
    .from('email_configs')
    .select('id, name, provider, from_email, smtp_host, is_verified, created_at')
    .eq('org_id', p.org_id as string)
    .order('created_at', { ascending: true })
  if (error) throw error
  // Ultimate Code Review 5.7: expõe from_email/smtp_host de uma org — PII
  // do negócio do cliente, sem rastro nenhum de quem consultou.
  await auditLog(ctx, { action: 'get_org_email_configs', target_org_id: p.org_id as string })
  return jsonResponse({ data: data ?? [] })
}

// ─── Mutações ─────────────────────────────────────────────────────────────────

async function deleteUser(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.user_id)) return jsonResponse({ error: 'user_id inválido (esperado UUID)' }, 400)
  const userId = p.user_id
  if (userId === ctx.adminId) return jsonResponse({ error: 'Não pode deletar a si mesmo' }, 400)

  // Achado MÉDIO 2026-09-04 (Fase 2 da mega-auditoria): era a única ação
  // irreversível do arquivo sem NENHUM campo de motivo (nem opcional) --
  // todas as outras concessões/ações sensíveis (reset_user_password,
  // grant_trial, grant_extra_leads, set_wa_*) exigem reason mínimo 5 chars.
  const reason = String(p.reason ?? '')
  if (reason.length < 5) return jsonResponse({ error: 'reason obrigatório (min 5 chars)' }, 400)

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
    // Ultimate Code Review Fase 28.2 (CRÍTICO): o bloqueio acima só cobre
    // "é o único usuário da org" — mas apagar o OWNER de uma org com vários
    // membros deixava a org sem dono nenhum e sem caminho de recuperação
    // pela UI (que depende de role==='owner' pra liberar exclusão de conta,
    // campos customizados, retenção de dados etc.). Exige rebaixar o owner
    // antes de excluí-lo, preservando a mesma invariante de 28.1.
    if (profile.role === 'owner') {
      return jsonResponse({
        error: 'Não é possível excluir o dono da organização — rebaixe-o a admin/member antes de excluir',
      }, 400)
    }
  }

  // Grava audit log ANTES da deleção — FK de target_user_id ainda existe.
  const auditId = await auditLog(ctx, {
    action: 'delete_user',
    target_user_id: userId,
    target_org_id: profile?.org_id ?? null,
    before: { email: user.email, name: profile?.name, role: profile?.role },
    metadata: { reason },
  })

  const { error } = await ctx.adminClient.auth.admin.deleteUser(userId)
  if (error) throw error

  // Achado MÉDIO 2026-09-04 (Fase 2 da mega-auditoria): mesmo motivo de
  // deleteOrg acima — o usuário removido não era avisado. to_email explícito
  // (já capturado em `user` antes da deleção) porque profile?.org_id não é
  // necessariamente do próprio usuário deletado (é um membro, não o owner) —
  // o lookup por org_id de send-transactional-email sempre resolve pro
  // OWNER da org, que não é quem está sendo excluído aqui.
  sendTransactionalEmail('account_deletion', {
    org_id: profile?.org_id ?? undefined,
    to_email: user.email,
    user_name: profile?.name ?? undefined,
  })

  return jsonResponse({ ok: true, audit_id: auditId })
}

// ─── NOVAS AÇÕES ADMIN ────────────────────────────────────────────────────────

// 1. Estender grace period — concede N dias extras para recuperar pagamento
async function extendGracePeriod(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  const days = Number(p.days ?? 7)
  if (!Number.isInteger(days) || days < 1 || days > 30) {
    return jsonResponse({ error: 'days deve ser entre 1 e 30' }, 400)
  }
  const orgId = String(p.org_id)

  const { data: sub } = await ctx.adminClient
    .from('subscriptions').select('status, grace_period_end').eq('org_id', orgId).maybeSingle()
  if (!sub) return jsonResponse({ error: 'Assinatura não encontrada' }, 404)

  // Bloquear operação em assinaturas canceladas — grace period não faz sentido
  if (sub.status === 'canceled') {
    return jsonResponse({ error: 'Assinatura cancelada. Use grant_trial para reativar acesso.' }, 400)
  }

  // Preserva status atual — só força past_due se já estava nesse estado ou pior.
  // Regredir uma org 'active' para 'past_due' quebraria o acesso do cliente.
  const newStatus = ['active', 'trialing'].includes(sub.status) ? sub.status : 'past_due'
  const newGrace = new Date(Date.now() + days * 86_400_000).toISOString()
  const { error } = await ctx.adminClient
    .from('subscriptions')
    .update({ grace_period_end: newGrace, status: newStatus })
    .eq('org_id', orgId)
  if (error) throw error

  const auditId = await auditLog(ctx, {
    action: 'extend_grace_period',
    target_org_id: orgId,
    before: { grace_period_end: sub.grace_period_end, status: sub.status },
    after:  { grace_period_end: newGrace, status: newStatus, days_granted: days },
  })
  return jsonResponse({ ok: true, grace_period_end: newGrace, status: newStatus, audit_id: auditId })
}

// 2. Resetar quota de IA da semana atual — útil após upgrade de plano
async function resetAiQuota(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  const orgId = String(p.org_id)

  // Calcula início da semana atual (segunda-feira UTC)
  const now = new Date()
  const dayOfWeek = now.getUTCDay()
  const diffToMonday = (dayOfWeek === 0 ? -6 : 1 - dayOfWeek)
  const monday = new Date(now)
  monday.setUTCDate(now.getUTCDate() + diffToMonday)
  monday.setUTCHours(0, 0, 0, 0)
  const weekStart = monday.toISOString().slice(0, 10)

  const { data: quota } = await ctx.adminClient
    .from('ai_weekly_quota').select('count, week_start').eq('org_id', orgId).eq('week_start', weekStart).maybeSingle()

  const { error } = await ctx.adminClient
    .from('ai_weekly_quota')
    .upsert({ org_id: orgId, week_start: weekStart, count: 0, notified_80: false, notified_100: false },
             { onConflict: 'org_id,week_start' })
  if (error) throw error

  const auditId = await auditLog(ctx, {
    action: 'reset_ai_quota',
    target_org_id: orgId,
    before: { count: quota?.count ?? 0, week_start: weekStart },
    after:  { count: 0, week_start: weekStart },
  })
  return jsonResponse({ ok: true, week_start: weekStart, previous_count: quota?.count ?? 0, audit_id: auditId })
}

// Ultimate Code Review Fase 6 — mesma ideia de grantExtraLeads, mas pro eixo
// de qualificações de IA. Espelha o top-up self-service pago (migration 162):
// soma em extra_ai_qualifications, saldo persistente consumido só depois da
// cota semanal do plano esgotar (increment_ai_quota já implementa essa
// ordem), nunca reseta sozinho — diferente de resetAiQuota acima, que zera a
// cota semanal em vez de dar um extra.
async function grantExtraAiQualifications(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  const orgId = String(p.org_id)
  const amount = Number(p.amount)
  if (!Number.isInteger(amount) || amount < 1 || amount > 100_000) {
    return jsonResponse({ error: 'amount inválido (1 a 100.000)' }, 400)
  }
  const reason = String(p.reason ?? '')
  if (reason.length < 5) return jsonResponse({ error: 'reason obrigatório (min 5 chars)' }, 400)

  const { data: before, error: bErr } = await ctx.adminClient
    .from('organizations').select('id, name, extra_ai_qualifications').eq('id', orgId).maybeSingle()
  if (bErr || !before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  // client_request_id: mesmo raciocínio de grantExtraLeads acima.
  const clientRequestId = typeof p.client_request_id === 'string' && p.client_request_id.length > 0
    ? `admin_grant:${p.client_request_id}`
    : null

  const { data: rpcResult, error: rpcErr } = await ctx.adminClient.rpc('add_extra_ai_qualifications', {
    p_org_id: orgId,
    p_amount: amount,
    p_stripe_session_id: clientRequestId,
  })
  if (rpcErr) throw rpcErr
  const newTotal = (rpcResult as { extra_ai_qualifications?: number } | null)?.extra_ai_qualifications ?? null

  const auditId = await auditLog(ctx, {
    action: 'grant_extra_ai_qualifications',
    target_org_id: orgId,
    before: { extra_ai_qualifications: before.extra_ai_qualifications },
    after:  { extra_ai_qualifications: newTotal },
    metadata: { reason, amount },
  })
  return jsonResponse({ ok: true, extra_ai_qualifications: newTotal, audit_id: auditId })
}

// Contrapartida de grantExtraAiQualifications — corrige uma concessão manual
// feita por engano. deduct_extra_ai_qualifications (migration 162) satura em
// 0 em vez de ir negativo.
async function revokeExtraAiQualifications(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  const orgId = String(p.org_id)
  const amount = Number(p.amount)
  if (!Number.isInteger(amount) || amount < 1 || amount > 100_000) {
    return jsonResponse({ error: 'amount inválido (1 a 100.000)' }, 400)
  }
  const reason = String(p.reason ?? '')
  if (reason.length < 5) return jsonResponse({ error: 'reason obrigatório (min 5 chars)' }, 400)

  const { data: before, error: bErr } = await ctx.adminClient
    .from('organizations').select('id, name, extra_ai_qualifications').eq('id', orgId).maybeSingle()
  if (bErr || !before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  // Achado HIGH da auditoria 2026-10-02: mesmo raciocínio de revokeExtraLeads acima.
  const clientRequestId = typeof p.client_request_id === 'string' && p.client_request_id.length > 0
    ? `admin_revoke:${p.client_request_id}`
    : null

  const { data: rpcResult, error: rpcErr } = await ctx.adminClient.rpc('deduct_extra_ai_qualifications', {
    p_org_id: orgId,
    p_amount: amount,
    p_idempotency_key: clientRequestId,
  })
  if (rpcErr) throw rpcErr
  const newTotal = (rpcResult as { extra_ai_qualifications?: number } | null)?.extra_ai_qualifications ?? null

  const auditId = await auditLog(ctx, {
    action: 'revoke_extra_ai_qualifications',
    target_org_id: orgId,
    before: { extra_ai_qualifications: before.extra_ai_qualifications },
    after:  { extra_ai_qualifications: newTotal },
    metadata: { reason, amount },
  })
  return jsonResponse({ ok: true, extra_ai_qualifications: newTotal, audit_id: auditId })
}

// 3. Desconectar todas as instâncias WhatsApp da org (medida de segurança)
async function disconnectWaInstances(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  const orgId = String(p.org_id)

  // Achado MÉDIO 2026-09-04 (Fase 2 da mega-auditoria): diferente das outras
  // ações de WhatsApp (set_wa_warmup_level, set_wa_risk_profile,
  // clear_wa_throttle), esta não validava reason no servidor — a UI
  // bloqueava sem motivo, mas quem chamasse a Edge Function direto (JWT
  // válido) desconectava todas as instâncias sem deixar motivo real no
  // audit log (caía no literal genérico 'Admin action').
  const reason = String(p.reason ?? '')
  if (reason.length < 5) return jsonResponse({ error: 'reason obrigatório (min 5 chars)' }, 400)

  const { data: instances } = await ctx.adminClient
    .from('whatsapp_instances').select('id, instance_name, status').eq('org_id', orgId)
  if (!instances?.length) return jsonResponse({ ok: true, disconnected: 0 })

  // Achado MÉDIO 2026-09-04 (Fase 2 da mega-auditoria): diferente de
  // suspendOrg/deleteOrg (que já pausam campanhas 'enviando'/'agendada'
  // antes de agir), disconnectWaInstances nunca fazia isso — um lote de
  // send-whatsapp já em voo continuava mandando mensagem pela instância que
  // acabou de ser desconectada por motivo de segurança. send-whatsapp já
  // tem uma "pausa cooperativa" (recheca campaigns.status a cada N
  // mensagens, para se vira 'pausada') — pausar aqui também interrompe um
  // lote em andamento, não só impede lotes futuros. pause_reason dedicado
  // ('wa_disconnected', migration 487) em vez de reusar 'org_suspended'
  // (semântica errada — a org não foi suspensa) evita confundir rotinas de
  // auto-resume que tratam pause_reason por valor específico.
  await ctx.adminClient
    .from('campaigns')
    .update({ status: 'pausada', pause_reason: 'wa_disconnected' })
    .eq('org_id', orgId)
    .in('status', ['enviando', 'agendada'])

  // Chama Evolution API para desconectar realmente (best-effort — falha não bloqueia)
  const evoResults: string[] = []
  for (const inst of instances.filter(i => i.status === 'connected')) {
    try {
      const evoUrl = (inst as any).evolution_url || EVO_URL
      const apiKey = EVO_KEY
      await fetch(`${evoUrl}/instance/logout/${encodeURIComponent(inst.instance_name)}`, {
        method: 'DELETE',
        headers: { apikey: apiKey },
        signal: AbortSignal.timeout(8_000),
      })
      evoResults.push(inst.instance_name)
    } catch (e) {
      await logError(ctx.adminClient, { functionName: 'admin-actions', error: e, orgId, severity: 'warning', context: { action: 'disconnect_wa_instances', instance_name: inst.instance_name } })
      console.warn(`[admin] logout Evolution falhou para ${inst.instance_name}:`, e)
    }
  }

  const { error } = await ctx.adminClient
    .from('whatsapp_instances')
    .update({ status: 'disconnected', qr_code: null, webhook_registered: false })
    .eq('org_id', orgId)
    .neq('status', 'disconnected')
  if (error) throw error

  const auditId = await auditLog(ctx, {
    action: 'disconnect_wa_instances',
    target_org_id: orgId,
    before: { instances: instances.map(i => ({ id: i.id, name: i.instance_name, status: i.status })) },
    after:  { status: 'disconnected', count: instances.length },
    metadata: { reason, evo_logout: evoResults },
  })
  return jsonResponse({ ok: true, disconnected: instances.length, evo_logged_out: evoResults.length, audit_id: auditId })
}

// 3.5. Ajustar manualmente o dia de aquecimento de uma instância WhatsApp
// (ferramenta de teste — elimina a necessidade de UPDATE via SSH/psql pra
// simular um número maduro ou num dia específico do warm-up).
async function setWaWarmupLevel(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.instance_id)) return jsonResponse({ error: 'instance_id inválido' }, 400)
  const instanceId = String(p.instance_id)

  const targetDay = Number(p.target_day)
  if (!Number.isInteger(targetDay) || targetDay < 1 || targetDay > 365) {
    return jsonResponse({ error: 'target_day deve ser um inteiro entre 1 e 365' }, 400)
  }

  const reason = String(p.reason ?? '')
  if (reason.length < 5) return jsonResponse({ error: 'reason obrigatório (min 5 chars)' }, 400)

  const { data: instance, error: fetchErr } = await ctx.adminClient
    .from('whatsapp_instances')
    .select('id, org_id, instance_name, status, connected_at')
    .eq('id', instanceId)
    .maybeSingle()
  if (fetchErr) throw fetchErr
  if (!instance) return jsonResponse({ error: 'Instância não encontrada' }, 404)
  if (instance.status !== 'connected') {
    return jsonResponse({ error: 'Só é possível ajustar o aquecimento de uma instância conectada' }, 400)
  }

  // -1h de margem pra não cair exatamente na borda de virada de dia que
  // getWarmupState() calcula (Math.floor((now - connectedMs) / 86_400_000) + 1) —
  // sem isso, um cálculo de borda poderia mostrar target_day - 1 em vez de target_day.
  const targetConnectedAt = new Date(Date.now() - (targetDay - 1) * 86_400_000 - 3_600_000).toISOString()

  const { error: updateErr } = await ctx.adminClient
    .from('whatsapp_instances')
    .update({ connected_at: targetConnectedAt })
    .eq('id', instanceId)
  if (updateErr) throw updateErr

  const auditId = await auditLog(ctx, {
    action: 'set_wa_warmup_level',
    target_org_id: instance.org_id,
    before: { connected_at: instance.connected_at },
    after: { connected_at: targetConnectedAt, target_day: targetDay },
    metadata: { reason, instance_name: instance.instance_name },
  })
  return jsonResponse({ ok: true, connected_at: targetConnectedAt, day_number: targetDay, audit_id: auditId })
}

// 3.6 (Fase 9.1 do plano Anti-ban v3). Superadmin ajusta livremente entre
// conservador/equilibrado/agressivo, e pode REVOGAR 'livre' (freio de
// emergência quando um cliente está queimando número e gerando risco pra
// plataforma) — mas NUNCA pode ATIVAR 'livre': isso exige o aceite do
// próprio cliente (gate na migration 348), senão a prova da Fase 3.5 perde
// o valor evidenciário.
async function setWaRiskProfile(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.instance_id)) return jsonResponse({ error: 'instance_id inválido' }, 400)
  const instanceId = String(p.instance_id)

  const targetProfile = String(p.risk_profile ?? '')
  if (!['conservador', 'equilibrado', 'agressivo'].includes(targetProfile)) {
    return jsonResponse({
      error: "risk_profile deve ser 'conservador', 'equilibrado' ou 'agressivo' — ativar 'livre' exige aceite do próprio cliente, o superadmin não pode fazer isso",
    }, 400)
  }

  const reason = String(p.reason ?? '')
  if (reason.length < 5) return jsonResponse({ error: 'reason obrigatório (min 5 chars)' }, 400)

  const { data: instance, error: fetchErr } = await ctx.adminClient
    .from('whatsapp_instances')
    .select('id, org_id, instance_name, risk_profile')
    .eq('id', instanceId)
    .maybeSingle()
  if (fetchErr) throw fetchErr
  if (!instance) return jsonResponse({ error: 'Instância não encontrada' }, 404)

  const wasUnrestricted = instance.risk_profile === 'livre'

  const { error: updateErr } = await ctx.adminClient
    .from('whatsapp_instances')
    .update({ risk_profile: targetProfile })
    .eq('id', instanceId)
  if (updateErr) throw updateErr

  // Evento visível ao cliente (Fase 9.1b) — distinto do genérico
  // 'risk_profile_changed' que o trigger da migration 351 já grava, pra
  // deixar claro na linha do tempo do chip que foi uma ação do superadmin.
  if (wasUnrestricted) {
    await ctx.adminClient.rpc('log_wa_instance_event', {
      p_org_id: instance.org_id,
      p_instance_id: instanceId,
      p_event_type: 'wa_unrestricted_revoked_by_admin',
      p_detail: { reason, to: targetProfile },
    })
  }

  const auditId = await auditLog(ctx, {
    action: 'set_wa_risk_profile',
    target_org_id: instance.org_id,
    before: { risk_profile: instance.risk_profile },
    after: { risk_profile: targetProfile },
    metadata: { reason, instance_name: instance.instance_name, revoked_unrestricted: wasUnrestricted },
  })
  return jsonResponse({ ok: true, risk_profile: targetProfile, audit_id: auditId })
}

// Fase 9.1 do plano Anti-ban v3 — limpa o freio de saúde ativo (Fase 4).
// Ferramenta de diagnóstico/emergência: o freio é recalculado do zero a
// cada envio a partir do score atual (throttle_reason/until são só
// informativos, ver comentário da coluna na migration 349), então limpar
// aqui não "desliga" a proteção — se o score continuar baixo no próximo
// envio, o freio volta a ser aplicado sozinho.
async function clearWaThrottle(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.instance_id)) return jsonResponse({ error: 'instance_id inválido' }, 400)
  const instanceId = String(p.instance_id)

  const reason = String(p.reason ?? '')
  if (reason.length < 5) return jsonResponse({ error: 'reason obrigatório (min 5 chars)' }, 400)

  const { data: instance, error: fetchErr } = await ctx.adminClient
    .from('whatsapp_instances')
    .select('id, org_id, instance_name, throttle_reason')
    .eq('id', instanceId)
    .maybeSingle()
  if (fetchErr) throw fetchErr
  if (!instance) return jsonResponse({ error: 'Instância não encontrada' }, 404)

  const { error: updateErr } = await ctx.adminClient
    .from('whatsapp_instances')
    .update({ throttle_reason: null, throttle_until: null })
    .eq('id', instanceId)
  if (updateErr) throw updateErr

  await ctx.adminClient.rpc('log_wa_instance_event', {
    p_org_id: instance.org_id,
    p_instance_id: instanceId,
    p_event_type: 'health_throttle_cleared',
    p_detail: { reason, cleared_by: 'admin' },
  })

  const auditId = await auditLog(ctx, {
    action: 'clear_wa_throttle',
    target_org_id: instance.org_id,
    before: { throttle_reason: instance.throttle_reason },
    after: { throttle_reason: null },
    metadata: { reason, instance_name: instance.instance_name },
  })
  return jsonResponse({ ok: true, audit_id: auditId })
}

// Fecha o gap da Fase 9.1 do plano Anti-ban v3 ("forçar re-diagnóstico de
// saúde", nunca implementado) — achado em produção (2026-07-31): a detecção
// de queda de conexão é reativa (webhook, abrir "Conexões", campanha ativa)
// e uma instância pode ficar 'connected' no banco por horas depois de cair
// de verdade. Reusa o mesmo motor da reconciliação periódica
// (_shared/wa-connection-check.ts, check-wa-connections), sob demanda e para
// uma instância só — sem exigir "reason": não é uma decisão de negócio, é
// só corrigir o status pra bater com a realidade.
async function forceRecheckWaConnection(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.instance_id)) return jsonResponse({ error: 'instance_id inválido' }, 400)
  const instanceId = String(p.instance_id)

  const { data: instance, error: fetchErr } = await ctx.adminClient
    .from('whatsapp_instances')
    .select('id, org_id, instance_name, status')
    .eq('id', instanceId)
    .maybeSingle()
  if (fetchErr) throw fetchErr
  if (!instance) return jsonResponse({ error: 'Instância não encontrada' }, 404)

  const result = await reconcileConnectedInstances(ctx.adminClient, EVO_URL, EVO_KEY, { instanceIds: [instanceId] })
  const wasCorrected = result.disconnected.length > 0

  const auditId = await auditLog(ctx, {
    action: 'force_recheck_wa_connection',
    target_org_id: instance.org_id,
    before: { status: instance.status },
    after: { status: wasCorrected ? 'disconnected' : instance.status },
    metadata: { instance_name: instance.instance_name },
  })
  return jsonResponse({
    ok: true,
    audit_id: auditId,
    corrected: wasCorrected,
    message: wasCorrected
      ? 'Status corrigido: a instância estava marcada como conectada mas a Evolution reporta desconectada.'
      : instance.status === 'connected'
        ? 'Confirmado: a instância está de fato conectada.'
        : `Instância já está marcada como "${instance.status}" — nada a corrigir.`,
  })
}

// Bloco 7 (Fase 2) -- equivalente pra Meta do reactivateWebhook que o
// dono da org já tem em Connections.tsx: reusa o mesmo helper
// compartilhado (registerMetaWebhook) e get_meta_token, como caminho de
// suporte/superadmin quando o cliente não conseguir resolver sozinho.
async function reconcileMetaWebhook(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.instance_id)) return jsonResponse({ error: 'instance_id inválido' }, 400)
  const instanceId = String(p.instance_id)

  const { data: instance, error: fetchErr } = await ctx.adminClient
    .from('whatsapp_instances')
    .select('id, org_id, instance_name, provider, phone_number_id, webhook_registered')
    .eq('id', instanceId)
    .maybeSingle()
  if (fetchErr) throw fetchErr
  if (!instance) return jsonResponse({ error: 'Instância não encontrada' }, 404)
  if (instance.provider !== 'meta_official') return jsonResponse({ error: 'Esta ação só se aplica a instâncias da API oficial da Meta' }, 400)
  if (!instance.phone_number_id) return jsonResponse({ error: 'Instância sem phone_number_id configurado' }, 409)

  const { data: accessToken, error: tokenErr } = await ctx.adminClient.rpc('get_meta_token', { p_instance_id: instanceId })
  if (tokenErr || !accessToken) return jsonResponse({ error: 'Token da Meta indisponível para essa instância' }, 502)

  const result = await registerMetaWebhook(instance.phone_number_id, accessToken)
  const { error: updateErr } = await ctx.adminClient
    .from('whatsapp_instances')
    .update({ webhook_registered: result.success })
    .eq('id', instanceId)
  if (updateErr) throw updateErr

  const auditId = await auditLog(ctx, {
    action: 'reconcile_meta_webhook',
    target_org_id: instance.org_id,
    before: { webhook_registered: instance.webhook_registered },
    after: { webhook_registered: result.success },
    metadata: { instance_name: instance.instance_name, error: result.error ?? null },
  })
  return jsonResponse({
    ok: result.success,
    audit_id: auditId,
    message: result.success
      ? 'Webhook da Meta registrado com sucesso.'
      : `Falha ao registrar: ${result.error ?? 'erro desconhecido'}`,
  })
}

// Fase 9.1 — leitura sob demanda da mesma nota de saúde que o cliente vê
// (get_instance_health, migration 349/350), usando o bypass de service_role
// já existente ali (p_org_id) em vez de duplicar a lógica de cálculo.
async function getWaInstanceHealth(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.instance_id)) return jsonResponse({ error: 'instance_id inválido' }, 400)
  const instanceId = String(p.instance_id)

  const { data: instance, error: fetchErr } = await ctx.adminClient
    .from('whatsapp_instances')
    .select('org_id')
    .eq('id', instanceId)
    .maybeSingle()
  if (fetchErr) throw fetchErr
  if (!instance) return jsonResponse({ error: 'Instância não encontrada' }, 404)

  const { data: health, error: healthErr } = await ctx.adminClient.rpc('get_instance_health', {
    p_instance_id: instanceId,
    p_org_id: instance.org_id,
  })
  if (healthErr) throw healthErr
  // Cobertura de audit log consistente com getWaInstanceEvents (irmã direta
  // logo abaixo, já loga) — achado MÉDIO da Fase 2 da mega-auditoria.
  await auditLog(ctx, { action: 'get_wa_instance_health', target_org_id: instance.org_id, metadata: { instance_id: instanceId } })
  return jsonResponse({ data: health })
}

// Fase 9.1/9.2 — histórico completo do chip (Fase 7) pra qualquer org, pro
// painel admin renderizar a mesma linha do tempo que o cliente vê.
async function getWaInstanceEvents(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.instance_id)) return jsonResponse({ error: 'instance_id inválido' }, 400)
  const limit = Math.min(Math.max(Number(p.limit) || 30, 1), 200)
  const { data, error } = await ctx.adminClient
    .from('whatsapp_instance_events')
    .select('id, event_type, detail, created_at')
    .eq('instance_id', p.instance_id as string)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  // Ultimate Code Review 5.7: histórico de eventos de uma instância WhatsApp
  // de cliente, sem rastro nenhum de quem consultou.
  await auditLog(ctx, { action: 'get_wa_instance_events', metadata: { instance_id: p.instance_id } })
  return jsonResponse({ data: data ?? [] })
}

// Fase 9.3 — visão global do pool de sessões no IP único da VPS: total de
// instâncias conectadas (hoje sem nenhum teto nem medição), distribuição
// por org, e quantas estão com freio ativo agora. Só existe aqui — todas as
// outras consultas do sistema filtram por org_id (não há visão cross-org
// pro usuário final, corretamente).
async function getWaIpPoolStatus(ctx: Awaited<ReturnType<typeof requireAdmin>>, _p: Record<string, unknown>) {
  const { data: rows, error } = await ctx.adminClient
    .from('whatsapp_instances')
    .select('id, org_id, instance_name, throttle_reason, connected_at')
    .eq('status', 'connected')
  if (error) throw error

  const instances = rows ?? []
  const orgIds = Array.from(new Set(instances.map(r => r.org_id)))
  const orgNameById = new Map<string, string>()
  if (orgIds.length > 0) {
    const { data: orgs, error: orgErr } = await ctx.adminClient
      .from('organizations')
      .select('id, name')
      .in('id', orgIds)
    if (orgErr) throw orgErr
    for (const o of orgs ?? []) orgNameById.set(o.id, o.name)
  }

  const byOrgMap = new Map<string, { org_id: string; org_name: string; count: number }>()
  for (const inst of instances) {
    const existing = byOrgMap.get(inst.org_id)
    if (existing) existing.count += 1
    else byOrgMap.set(inst.org_id, { org_id: inst.org_id, org_name: orgNameById.get(inst.org_id) ?? '—', count: 1 })
  }

  return jsonResponse({
    total_connected: instances.length,
    by_org: Array.from(byOrgMap.values()).sort((a, b) => b.count - a.count),
    at_risk_count: instances.filter(i => i.throttle_reason).length,
  })
}

// 4. Conceder trial temporário — ativa org por N dias sem Stripe (admin override)
async function grantTrial(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  const days = Number(p.days ?? 7)
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    return jsonResponse({ error: 'days deve ser entre 1 e 90' }, 400)
  }
  const plan = String(p.plan ?? 'inicial')
  if (!['basico', 'inicial', 'pro', 'business'].includes(plan)) {
    return jsonResponse({ error: 'plan inválido' }, 400)
  }
  const orgId = String(p.org_id)
  const reason = String(p.reason ?? '')
  if (reason.length < 5) return jsonResponse({ error: 'reason obrigatório (min 5 chars)' }, 400)

  const periodEnd = new Date(Date.now() + days * 86_400_000).toISOString()
  const newLeadsLimit = ({ basico: 200, inicial: 450, pro: 1300, business: 15000 } as Record<string, number>)[plan] ?? 450

  const { data: prevSub } = await ctx.adminClient
    .from('subscriptions').select('status, plan, current_period_end, stripe_subscription_id').eq('org_id', orgId).maybeSingle()

  // Bloqueia sobrescrever QUALQUER subscription Stripe real — evita órfãar o
  // stripe_subscription_id verdadeiro. Fase 28.3 (ALTO): a checagem original
  // só cobria status==='active' — uma org em 'trialing' ou 'past_due' REAL
  // (cliente sendo cobrado de verdade, ou trial nativo do Stripe) passava
  // direto, e o upsert sobrescrevia o id real pelo sentinel admin_trial_*.
  // Todo handler do stripe-webhook busca por stripe_subscription_id e faz
  // `if (!existing) break` — renovação/cobrança falhando/cancelamento reais
  // passam a ser descartados silenciosamente, mesmo o cliente sendo cobrado.
  // admin_trial_*/admin_grant_* são sentinelas locais, não assinaturas Stripe
  // reais — só esses dois prefixos (ou nenhum id) são seguros de sobrescrever.
  if (
    prevSub?.stripe_subscription_id &&
    !prevSub.stripe_subscription_id.startsWith('admin_trial_') &&
    !prevSub.stripe_subscription_id.startsWith('admin_grant_')
  ) {
    return jsonResponse({
      error: 'Org com subscription Stripe real (status atual: ' + (prevSub?.status ?? 'desconhecido') + '). Cancele no Stripe primeiro ou use "Estender grace period".',
    }, 409)
  }

  // IMPORTANTE: stripe_subscription_id precisa ser NÃO-null para o OrgContext não bloquear.
  // OrgContext.needsPlan = trialing && !stripe_sub_id → null causaria redirect para billing.
  // Usamos prefixo 'admin_trial_' como sentinela para identificar trials manuais.
  const trialSubId = `admin_trial_${orgId.slice(0, 8)}_${Date.now()}`

  const { error: subErr } = await ctx.adminClient
    .from('subscriptions')
    .upsert({
      org_id: orgId,
      status: 'trialing',
      plan,
      current_period_end: periodEnd,
      stripe_subscription_id: trialSubId,  // sentinela: não-null para o gate funcionar
      cancel_at_period_end: true,           // auto-expira ao fim do trial
    }, { onConflict: 'org_id' })
  if (subErr) throw subErr

  // Atualiza plan e leads_limit na org
  const { error: orgErr } = await ctx.adminClient
    .from('organizations')
    .update({ plan, leads_limit: newLeadsLimit })
    .eq('id', orgId)
  if (orgErr) throw orgErr

  const auditId = await auditLog(ctx, {
    action: 'grant_trial',
    target_org_id: orgId,
    before: { status: prevSub?.status, plan: prevSub?.plan },
    after:  { status: 'trialing', plan, days, period_end: periodEnd },
    metadata: { reason },
  })
  return jsonResponse({ ok: true, plan, period_end: periodEnd, days, audit_id: auditId })
}

// 5a. Leitura: log de auditoria da org (últimas 50 ações)
async function getOrgAuditLog(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  // Ultimate Code Review 5.10: filtra por target_org_id_snapshot (migration
  // 374), não pela coluna com FK ON DELETE SET NULL — senão o histórico de
  // uma org já excluída (o caso que mais importa investigar) some sozinho
  // quando o próprio delete_org dispara o cascade.
  const { data, error } = await ctx.adminClient
    .from('admin_audit_log')
    .select('id, created_at, action, admin_id, before, after, metadata')
    .eq('target_org_id_snapshot', String(p.org_id))
    .order('created_at', { ascending: false })
    .limit(50)
  if (error) throw error
  // Cobertura de audit log consistente — achado MÉDIO da Fase 2 da
  // mega-auditoria (leituras cross-org sem critério de quais logavam).
  await auditLog(ctx, { action: 'get_org_audit_log', target_org_id: String(p.org_id) })
  return jsonResponse({ logs: data ?? [] })
}

// 5b. Leitura: quota de IA da org (semana atual e histórico)
async function getOrgAiQuota(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  const { data, error } = await ctx.adminClient
    .from('ai_weekly_quota')
    .select('week_start, count, notified_80, notified_100')
    .eq('org_id', String(p.org_id))
    .order('week_start', { ascending: false })
    .limit(8)
  if (error) throw error
  await auditLog(ctx, { action: 'get_org_ai_quota', target_org_id: String(p.org_id) })
  return jsonResponse({ quota: data ?? [] })
}

// Histórico de reembolsos proporcionais da org — pro painel admin exibir.
// Também sinaliza se algum cartão/e-mail/IP usado por essa org já apareceu em
// reembolso de OUTRA org (rastreio cruzado da regra de reincidência em
// cancel-subscription — adendo pós-revisão de segurança).
async function getOrgRefundHistory(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  const orgId = String(p.org_id)

  const { data: refunds, error } = await ctx.adminClient
    .from('subscription_refunds')
    .select('id, refund_amount_cents, card_fingerprint, billing_email, account_email, ip_address, stripe_refund_id, created_at')
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
  if (error) throw error

  const fingerprints = [...new Set((refunds ?? []).map(r => r.card_fingerprint).filter(Boolean))] as string[]
  const billingEmails = [...new Set((refunds ?? []).map(r => r.billing_email).filter(Boolean))] as string[]
  const accountEmails = [...new Set((refunds ?? []).map(r => r.account_email).filter(Boolean))] as string[]
  const ips = [...new Set((refunds ?? []).map(r => r.ip_address).filter(Boolean))] as string[]

  const sharedFingerprints = new Set<string>()
  const sharedBillingEmails = new Set<string>()
  const sharedAccountEmails = new Set<string>()
  const sharedIps = new Set<string>()

  // 4 queries .in() separadas (uma por coluna) em vez de um único .or() com
  // os valores concatenados manualmente em string — card_fingerprint/
  // billing_email/account_email/ip_address vêm de dado enviado pelo próprio
  // usuário no checkout, e concatenar sem escapar permitia injeção de
  // sintaxe de filtro PostgREST (vírgula/parênteses no valor alterando a
  // query). .in() do supabase-js escapa os valores internamente.
  const selectSharedCols = 'card_fingerprint, billing_email, account_email, ip_address, org_id'
  const [byFingerprint, byBillingEmail, byAccountEmail, byIp] = await Promise.all([
    fingerprints.length > 0
      ? ctx.adminClient.from('subscription_refunds').select(selectSharedCols).in('card_fingerprint', fingerprints).neq('org_id', orgId)
      : Promise.resolve({ data: [] as { card_fingerprint: string | null; billing_email: string | null; account_email: string | null; ip_address: string | null }[] }),
    billingEmails.length > 0
      ? ctx.adminClient.from('subscription_refunds').select(selectSharedCols).in('billing_email', billingEmails).neq('org_id', orgId)
      : Promise.resolve({ data: [] as { card_fingerprint: string | null; billing_email: string | null; account_email: string | null; ip_address: string | null }[] }),
    accountEmails.length > 0
      ? ctx.adminClient.from('subscription_refunds').select(selectSharedCols).in('account_email', accountEmails).neq('org_id', orgId)
      : Promise.resolve({ data: [] as { card_fingerprint: string | null; billing_email: string | null; account_email: string | null; ip_address: string | null }[] }),
    ips.length > 0
      ? ctx.adminClient.from('subscription_refunds').select(selectSharedCols).in('ip_address', ips).neq('org_id', orgId)
      : Promise.resolve({ data: [] as { card_fingerprint: string | null; billing_email: string | null; account_email: string | null; ip_address: string | null }[] }),
  ])

  for (const o of [...(byFingerprint.data ?? []), ...(byBillingEmail.data ?? []), ...(byAccountEmail.data ?? []), ...(byIp.data ?? [])]) {
    if (o.card_fingerprint) sharedFingerprints.add(o.card_fingerprint)
    if (o.billing_email) sharedBillingEmails.add(o.billing_email)
    if (o.account_email) sharedAccountEmails.add(o.account_email)
    if (o.ip_address) sharedIps.add(o.ip_address)
  }

  const { data: org } = await ctx.adminClient
    .from('organizations')
    .select('refund_exceptions_granted')
    .eq('id', orgId)
    .maybeSingle()

  // Ultimate Code Review 5.7: expõe card_fingerprint/billing_email/
  // account_email/ip_address — inclusive cruzando com OUTRAS orgs — sem
  // rastro nenhum de quem consultou.
  await auditLog(ctx, { action: 'get_org_refund_history', target_org_id: orgId })

  return jsonResponse({
    refunds: (refunds ?? []).map(r => ({
      ...r,
      seen_elsewhere:
        (r.card_fingerprint && sharedFingerprints.has(r.card_fingerprint)) ||
        (r.billing_email && sharedBillingEmails.has(r.billing_email)) ||
        (r.account_email && sharedAccountEmails.has(r.account_email)) ||
        (r.ip_address && sharedIps.has(r.ip_address)) || false,
    })),
    refund_exceptions_granted: org?.refund_exceptions_granted ?? 0,
  })
}

// ─── CRIAR MEMBRO EM ORG EXISTENTE ───────────────────────────────────────────
// Diferente de create_user_org (que cria org nova), esta action adiciona
// um usuário a uma organização já existente — exclusivo do superadmin.
async function createOrgMember(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido (esperado UUID)' }, 400)
  const orgId  = String(p.org_id)
  const email  = String(p.email ?? '').trim().toLowerCase()
  const name   = String(p.name ?? '').trim()
  const role   = String(p.role ?? 'member')
  const password = String(p.password ?? '')

  if (!isValidEmail(email)) return jsonResponse({ error: 'Email inválido' }, 400)
  if (email.length > 254) return jsonResponse({ error: 'Email muito longo' }, 400)
  if (name.length < 2 || name.length > 80) return jsonResponse({ error: 'Nome deve ter 2-80 caracteres' }, 400)
  if (/[<>]/.test(name)) return jsonResponse({ error: 'Nome contém caracteres inválidos' }, 400)
  if (!['owner', 'admin', 'member'].includes(role)) return jsonResponse({ error: 'Role inválido. Use owner, admin ou member' }, 400)
  if (password.length < 8 || password.length > 72) return jsonResponse({ error: 'Senha deve ter 8-72 caracteres' }, 400)

  // Verifica se org existe
  const { data: org } = await ctx.adminClient
    .from('organizations').select('id, name').eq('id', orgId).maybeSingle()
  if (!org) return jsonResponse({ error: 'Organização não encontrada' }, 404)

  // Ultimate Code Review Fase 28.1 (CRÍTICO): mesma invariante de
  // updateUserProfile — nunca criar um segundo owner na mesma org.
  if (role === 'owner') {
    const { data: existingOwner } = await ctx.adminClient
      .from('profiles').select('id').eq('org_id', orgId).eq('role', 'owner').maybeSingle()
    if (existingOwner) {
      return jsonResponse({ error: 'Esta organização já tem um dono — não é possível criar outro' }, 409)
    }
  }

  // Verifica se email já tem conta
  const { data: emailExists } = await ctx.adminClient.rpc('check_email_exists', { p_email: email })
  if (emailExists) return jsonResponse({ error: 'Este email já possui uma conta no DizPara' }, 409)

  // Cria usuário com user_metadata contendo org_id e role
  // O trigger handle_new_user vai criar o profile com esses dados
  const { data: created, error: createErr } = await ctx.adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { name, org_id: orgId, role },
  })
  if (createErr || !created.user) {
    if (createErr?.message?.includes('already registered') || createErr?.message?.includes('already been registered')) {
      return jsonResponse({ error: 'Este email já possui uma conta no DizPara' }, 409)
    }
    return jsonResponse({ error: createErr?.message ?? 'Falha ao criar usuário' }, 400)
  }

  const newUserId = created.user.id

  // Aguarda o trigger criar o profile e verifica
  let profile = null
  for (let i = 0; i < 5; i++) {
    await new Promise(r => setTimeout(r, 200))
    const { data } = await ctx.adminClient
      .from('profiles').select('id, org_id, role').eq('id', newUserId).maybeSingle()
    if (data) { profile = data; break }
  }

  // Se o trigger não criou o profile com a org correta, corrige manualmente
  if (!profile || profile.org_id !== orgId) {
    const { error: updateErr } = await ctx.adminClient
      .from('profiles')
      .upsert({ id: newUserId, org_id: orgId, name, role })
    if (updateErr) {
      await ctx.adminClient.auth.admin.deleteUser(newUserId)
      return jsonResponse({ error: 'Falha ao criar perfil do usuário — usuário removido' }, 500)
    }
  }

  const auditId = await auditLog(ctx, {
    action: 'create_org_member',
    target_org_id: orgId,
    target_user_id: newUserId,
    after: { email, name, role, org_id: orgId },
  })

  return jsonResponse({ ok: true, audit_id: auditId, user_id: newUserId })
}

// Filtra um `new_permissions` vindo de JSON não confiável pra manter só as
// chaves reconhecidas em PERMISSION_KEYS, coagindo cada valor pra boolean --
// hasPermission() (_shared/permissions.ts) lê `permissions[key]` sem
// Boolean(...), então uma chave conhecida com valor truthy não-boolean (ex.
// string "false") seria tratada como permissão concedida se gravada como veio.
function sanitizePermissions(raw: unknown): Partial<Record<PermissionKey, boolean>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const input = raw as Record<string, unknown>
  const sanitized: Partial<Record<PermissionKey, boolean>> = {}
  for (const key of PERMISSION_KEYS) {
    if (key in input) sanitized[key] = Boolean(input[key])
  }
  return sanitized
}

// ─── TRANSFERIR MEMBRO ENTRE ORGS ────────────────────────────────────────────
// Move um membro existente pra outra organização, ajustando role/permissions
// no destino. A lógica atômica (desvincular leads, apagar favoritos, pausar
// campanhas do usuário) vive inteira na RPC admin_transfer_member — aqui só
// valida payload, bloqueia mexer em platform admin e registra o audit log.
async function transferMember(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.user_id)) return jsonResponse({ error: 'user_id inválido (esperado UUID)' }, 400)
  if (!isValidUuid(p.new_org_id)) return jsonResponse({ error: 'new_org_id inválido (esperado UUID)' }, 400)
  const userId = p.user_id
  const newOrgId = p.new_org_id
  const newRole = String(p.new_role ?? '')
  const newPermissions = sanitizePermissions(p.new_permissions)

  if (!['owner', 'admin', 'member'].includes(newRole)) {
    return jsonResponse({ error: 'new_role inválido. Use owner, admin ou member' }, 400)
  }

  // Mutação com impacto comparável a deleteUser (move a pessoa de org,
  // desatribui leads, apaga favoritos permanentemente, pausa campanhas) --
  // mesma exigência de motivo documentado já usada nas outras ~12 ações
  // sensíveis/irreversíveis deste arquivo.
  const reason = String(p.reason ?? '')
  if (reason.length < 5) return jsonResponse({ error: 'reason obrigatório (min 5 chars)' }, 400)

  // Confirmação por nome da org de ORIGEM -- mesmo padrão de deleteOrg
  // (que valida confirm_name contra before.name). Aqui `before` é o profile
  // da PESSOA (não tem nome de org), então a comparação correta é contra
  // previousOrg.name, buscado mais abaixo a partir de before.org_id. Sem
  // essa checagem no servidor, a confirmação por nome no frontend
  // (TransferMemberDialog.tsx) era só um freio client-side, contornável
  // chamando a Edge Function direto.
  const confirmName = String(p.confirm_name ?? '').trim()

  // Anti-lateral-movement: mesmo padrão de updateUserProfile/deleteUser --
  // não mexe no perfil de outro platform admin por esta via.
  if (await isTargetPlatformAdmin(ctx, userId)) {
    return jsonResponse({
      error: 'Alvo é um platform admin — revogue o acesso admin antes de transferir',
    }, 403)
  }

  const { data: before } = await ctx.adminClient
    .from('profiles').select('id, name, role, org_id').eq('id', userId).maybeSingle()
  if (!before) return jsonResponse({ error: 'Usuário não encontrado' }, 404)

  const { data: newOrg } = await ctx.adminClient
    .from('organizations').select('id, name').eq('id', newOrgId).maybeSingle()
  if (!newOrg) return jsonResponse({ error: 'Organização de destino não encontrada' }, 404)

  // Simétrico à busca de newOrg -- sem isso, AdminAudit.tsx (que só hidrata
  // nome de org a partir de target_org_id, aqui sempre o destino) mostraria
  // o destino com nome legível e a origem como UUID cru no log.
  const { data: previousOrg } = await ctx.adminClient
    .from('organizations').select('id, name').eq('id', before.org_id).maybeSingle()

  if (confirmName !== previousOrg?.name) {
    return jsonResponse({ error: 'Confirmação inválida — digite o nome exato da organização atual' }, 400)
  }

  const { data: result, error } = await ctx.adminClient.rpc('admin_transfer_member', {
    p_user_id: userId,
    p_new_org_id: newOrgId,
    p_new_role: newRole,
    p_new_permissions: newPermissions,
  })
  if (error) return jsonResponse({ error: error.message }, 400)

  const impact = (Array.isArray(result) ? result[0] : result) as
    { leads_unassigned: number; favorites_deleted: number; campaigns_paused: number } | undefined

  const auditId = await auditLog(ctx, {
    action: 'transfer_member',
    target_user_id: userId,
    target_org_id: newOrgId,
    before: { org_id: before.org_id, role: before.role },
    after: { org_id: newOrgId, role: newRole },
    metadata: {
      reason,
      previous_org_id: before.org_id,
      previous_org_name: previousOrg?.name ?? null,
      new_org_name: newOrg.name,
      leads_unassigned: impact?.leads_unassigned ?? 0,
      favorites_deleted: impact?.favorites_deleted ?? 0,
      campaigns_paused: impact?.campaigns_paused ?? 0,
    },
  })

  return jsonResponse({
    ok: true,
    audit_id: auditId,
    leads_unassigned: impact?.leads_unassigned ?? 0,
    favorites_deleted: impact?.favorites_deleted ?? 0,
    campaigns_paused: impact?.campaigns_paused ?? 0,
  })
}

// ─── Fase 10 do plano mestre do servidor MCP (2026-10-21): visão do superadmin sobre ──────────
// tokens de API, endpoints de webhook e conexões MCP de uma org, + ações de controle de abuso.
// Mesmo padrão de getOrgWaInstances/getOrgEmailConfigs (leitura cross-org com audit log, porque
// expõe infraestrutura/escopos do cliente) e de suspendOrg/disconnectWaInstances (mutação com
// audit log em admin_audit_log -- nunca em org_activity_log, igual toda outra ação admin desta
// Edge Function). api_tokens/api_webhook_endpoints nunca têm GRANT pra authenticated (migrations
// 567/568) -- só dá pra ler/escrever via service_role (ctx.adminClient) ou RPC SECURITY DEFINER.
//
// DECISÃO (revisão de segurança + dono, 2026-10-21): as 3 mutações abaixo NÃO notificam a org
// afetada (sem insert em `notifications`, diferente do padrão de auto-desativação por falhas da
// migration 585). Avaliado e confirmado deliberadamente -- consistente com TODA outra ação admin
// já existente nesta Edge Function (suspend_org, disconnect_wa_instances,
// set_official_whatsapp_blocked também não notificam), e em controle de abuso notificar na hora
// pode tipar quem está sendo investigado. O cliente ainda vê o novo status passivamente na
// própria tela de /api. Não confundir com migration 585, que trata de uma DESATIVAÇÃO AUTOMÁTICA
// (sem ação humana por trás) -- cenário diferente, onde o aviso evita a integração "morrer em
// silêncio" sem que ninguém saiba.

async function getOrgApiIntegrations(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  const orgId = p.org_id

  const { data: tokens, error: tokErr } = await ctx.adminClient
    .from('api_tokens')
    .select('id, name, token_prefix, scopes, kind, created_at, expires_at, revoked_at, last_used_at')
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
  if (tokErr) throw tokErr

  const { data: webhooks, error: whErr } = await ctx.adminClient
    .from('api_webhook_endpoints')
    .select('id, name, url, status, consecutive_failures, last_success_at, last_failure_at, disabled_reason, created_at')
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
  if (whErr) throw whErr

  // get_mcp_status()/mcp_enabled_for() são escopados a auth.uid() -- aqui o admin quer o status
  // de QUALQUER org, então lê direto (mcp_disabled_at já é a parte que a própria org controla).
  const { data: org, error: orgErr } = await ctx.adminClient
    .from('organizations')
    .select('mcp_disabled_at, plan')
    .eq('id', orgId)
    .maybeSingle()
  if (orgErr) throw orgErr
  if (!org) return jsonResponse({ error: 'Org não encontrada' }, 404)

  const { data: mcpEnabledCombined, error: mcpErr } = await ctx.adminClient.rpc('mcp_enabled_for', { p_org_id: orgId })
  if (mcpErr) throw mcpErr

  // Exposição de infraestrutura/escopos do cliente a um admin -- auditável, mesmo padrão de
  // getOrgWaInstances/getOrgEmailConfigs (Ultimate Code Review 5.7).
  await auditLog(ctx, { action: 'get_org_api_integrations', target_org_id: orgId })

  return jsonResponse({
    api_tokens: (tokens ?? []).filter(t => t.kind === 'api'),
    mcp_connections: (tokens ?? []).filter(t => t.kind === 'mcp'),
    webhook_endpoints: webhooks ?? [],
    mcp_org_enabled: org.mcp_disabled_at === null,
    mcp_enabled_combined: mcpEnabledCombined === true,
  })
}

async function adminRevokeConnection(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.connection_id)) return jsonResponse({ error: 'connection_id inválido' }, 400)
  const connectionId = p.connection_id

  const { data: before } = await ctx.adminClient
    .from('api_tokens')
    .select('id, org_id, name, token_prefix, kind, revoked_at')
    .eq('id', connectionId)
    .maybeSingle()
  if (!before) return jsonResponse({ error: 'Conexão/token não encontrado' }, 404)
  if (before.revoked_at) return jsonResponse({ ok: true, already_revoked: true })

  // .is('revoked_at', null) torna o UPDATE condicional (não só a checagem acima): dois cliques
  // quase simultâneos (ou um retry de rede) não geram 2 UPDATEs + 2 entradas de audit log pra
  // mesma revogação -- achado LOW da revisão de segurança da Fase 10 (2026-10-21).
  const { data: updated, error } = await ctx.adminClient
    .from('api_tokens')
    .update({ revoked_at: new Date().toISOString(), revoked_by: ctx.adminId })
    .eq('id', connectionId)
    .is('revoked_at', null)
    .select('id')
  if (error) throw error
  if (!updated || updated.length === 0) return jsonResponse({ ok: true, already_revoked: true })

  const auditId = await auditLog(ctx, {
    action: 'admin_revoke_connection',
    target_org_id: before.org_id,
    before: { name: before.name, token_prefix: before.token_prefix, kind: before.kind },
  })
  return jsonResponse({ ok: true, audit_id: auditId })
}

async function adminDisableWebhookEndpoint(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.endpoint_id)) return jsonResponse({ error: 'endpoint_id inválido' }, 400)
  const endpointId = p.endpoint_id
  const reason = typeof p.reason === 'string' && p.reason.trim() ? p.reason.trim().slice(0, 500) : 'Desativado pelo administrador da plataforma'

  const { data: before } = await ctx.adminClient
    .from('api_webhook_endpoints')
    .select('id, org_id, name, url, status')
    .eq('id', endpointId)
    .maybeSingle()
  if (!before) return jsonResponse({ error: 'Endpoint não encontrado' }, 404)
  if (before.status === 'disabled') return jsonResponse({ ok: true, already_disabled: true })

  // .neq('status', 'disabled') torna o UPDATE condicional, mesmo raciocínio de
  // adminRevokeConnection acima (achado LOW da revisão de segurança da Fase 10).
  const { data: updated, error } = await ctx.adminClient
    .from('api_webhook_endpoints')
    .update({ status: 'disabled', disabled_at: new Date().toISOString(), disabled_reason: reason })
    .eq('id', endpointId)
    .neq('status', 'disabled')
    .select('id')
  if (error) throw error
  if (!updated || updated.length === 0) return jsonResponse({ ok: true, already_disabled: true })

  const auditId = await auditLog(ctx, {
    action: 'admin_disable_webhook_endpoint',
    target_org_id: before.org_id,
    before: { name: before.name, url: before.url, status: before.status },
    metadata: { reason },
  })
  return jsonResponse({ ok: true, audit_id: auditId })
}

async function adminSetOrgMcpEnabled(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  const orgId = p.org_id
  if (typeof p.enabled !== 'boolean') return jsonResponse({ error: '"enabled" (boolean) é obrigatório' }, 400)
  const enabled = p.enabled

  const { data: before } = await ctx.adminClient
    .from('organizations')
    .select('id, mcp_disabled_at')
    .eq('id', orgId)
    .maybeSingle()
  if (!before) return jsonResponse({ error: 'Org não encontrada' }, 404)

  const { error } = await ctx.adminClient
    .from('organizations')
    .update({ mcp_disabled_at: enabled ? null : new Date().toISOString() })
    .eq('id', orgId)
  if (error) throw error

  const auditId = await auditLog(ctx, {
    action: 'admin_set_org_mcp_enabled',
    target_org_id: orgId,
    before: { mcp_disabled_at: before.mcp_disabled_at },
    after: { enabled },
  })
  return jsonResponse({ ok: true, audit_id: auditId })
}
