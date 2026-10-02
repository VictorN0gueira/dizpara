// Efeitos colaterais do gateway: auditoria ("o que foi feito e por quem") e
// disparo dos eventos de automação que os triggers de banco só enviam quando a
// escrita vem de um usuário logado.

import type { AuditEntry, SupabaseLike } from './types.ts'

/**
 * Grava cada entrada em org_activity_log atribuída ao DONO do token
 * (actor_id = userId), com token_id e request_id no metadata -- o admin vê quem
 * fez, por qual token e consegue correlacionar com a resposta da API.
 * Nunca lança: falha de log não pode transformar uma escrita feita em erro.
 */
export async function flushAudit(
  sb: SupabaseLike,
  args: { orgId: string; userId: string; tokenId: string; requestId: string; entries: AuditEntry[] },
): Promise<void> {
  if (args.entries.length === 0) return
  const results = await Promise.allSettled(args.entries.map((entry) =>
    sb.rpc('log_org_event', {
      p_org_id: args.orgId,
      p_actor_id: args.userId,
      p_event_type: `api_${entry.action}`,
      p_entity_name: entry.entityName ?? null,
      p_metadata: { ...(entry.metadata ?? {}), token_id: args.tokenId, request_id: args.requestId, via: 'api' },
    })
  ))
  for (const r of results) {
    if (r.status === 'rejected') console.warn('[api-v1] falha ao gravar auditoria:', r.reason)
    else if (r.value?.error) console.warn('[api-v1] falha ao gravar auditoria:', r.value.error.message)
  }
}

export type AutomationEvent =
  | 'lead_created'
  | 'lead_status_changed'
  | 'tag_added'
  | 'lead_in_group'
  | 'form_submitted'

/**
 * Dispara um evento de automação no trigger-processor (que cuida dos DOIS
 * motores: automações clássicas e Fluxos PLUS).
 *
 * POR QUÊ AQUI: os triggers de banco fire_lead_created / fire_lead_status_changed
 * / fire_tag_added / fire_lead_in_group (migration 380) IGNORAM escritas feitas
 * com a role service_role -- pra os motores não se retroalimentarem. O gateway
 * escreve como service_role, então, sem este disparo explícito, uma automação
 * do cliente ("quando entrar lead novo, mande WhatsApp") não rodaria para leads
 * criados pela API -- uma diferença silenciosa de comportamento em relação à UI.
 * É o mesmo padrão de submit-capture-form e collect-leads.
 *
 * Nunca lança (uma automação que não disparou não pode desfazer a escrita já
 * feita); precisa ser AWAITED -- o isolate do edge runtime pode morrer logo
 * depois da resposta e descartar um fetch solto.
 */
export async function fireAutomationEvent(
  event: AutomationEvent,
  payload: { org_id: string; lead_id: string } & Record<string, unknown>,
): Promise<void> {
  const base = Deno.env.get('SUPABASE_URL') ?? ''
  const internalToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  if (!base || !internalToken) {
    console.warn(`[api-v1] evento de automação ${event} não disparado: SUPABASE_URL/INTERNAL_FUNCTION_TOKEN ausentes`)
    return
  }
  try {
    const res = await fetch(`${base}/functions/v1/trigger-processor`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-internal-token': internalToken },
      body: JSON.stringify({ event, ...payload }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) console.warn(`[api-v1] trigger-processor respondeu ${res.status} para ${event}`)
    await res.body?.cancel().catch(() => {})
  } catch (e) {
    console.warn(`[api-v1] falha ao disparar ${event}:`, e instanceof Error ? e.message : e)
  }
}
