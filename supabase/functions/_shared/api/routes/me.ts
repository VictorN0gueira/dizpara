// GET /v1/me -- "quem sou eu": confirma que o token funciona e devolve o ID da
// organização, os escopos efetivos, as cotas restantes e os limites de uso.
// É a primeira chamada que todo integrador faz (Postman/N8N): se voltar 200,
// a autenticação está certa.

import { getPlanRateLimits } from '../rate-limit.ts'
import { ok } from '../http.ts'
import { unwrap } from '../db-errors.ts'
import { defineRoute, errors, type RouteDef } from '../types.ts'

const ORG_COLUMNS = [
  'id', 'name', 'plan',
  'leads_used', 'leads_limit', 'extra_leads', 'leads_cycle_start',
  'leads_stored', 'leads_storage_cap',
  'whatsapp_campaigns_used', 'whatsapp_campaign_limit', 'extra_whatsapp_campaigns', 'whatsapp_campaign_cycle_start',
].join(',')

export const meRoutes: RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/me',
    scope: null,
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Dados do token, da organização, cotas restantes e limites de uso',
    handler: async (ctx) => {
      const [orgRes, profileRes, rateLimits] = await Promise.all([
        ctx.sb.from('organizations').select(ORG_COLUMNS).eq('id', ctx.orgId).maybeSingle(),
        ctx.sb.from('profiles').select('id,name,role').eq('id', ctx.userId).eq('org_id', ctx.orgId).maybeSingle(),
        getPlanRateLimits(ctx.sb, ctx.plan),
      ])
      const org = unwrap(orgRes) as Record<string, number | string | null> | null
      const profile = unwrap(profileRes) as { id: string; name: string | null; role: string } | null
      if (!org) throw errors.notFound('Organização')

      const leadsLimit = Number(org.leads_limit ?? 0)
      const leadsUsed = Number(org.leads_used ?? 0)
      const leadsExtra = Number(org.extra_leads ?? 0)
      const storageCap = org.leads_storage_cap === null ? null : Number(org.leads_storage_cap)
      const storageStored = Number(org.leads_stored ?? 0)
      const waLimit = Number(org.whatsapp_campaign_limit ?? 0)
      const waUsed = Number(org.whatsapp_campaigns_used ?? 0)
      const waExtra = Number(org.extra_whatsapp_campaigns ?? 0)

      return ok({
        organization: { id: org.id, name: org.name, plan: org.plan },
        user: profile ? { id: profile.id, name: profile.name, role: profile.role } : { id: ctx.userId },
        token: { id: ctx.tokenId, scopes: Array.from(ctx.scopes).sort(), can_export_leads: ctx.canExportLeads },
        quotas: {
          lead_captures: {
            used: leadsUsed,
            limit: leadsLimit,
            extra: leadsExtra,
            remaining: Math.max(0, leadsLimit - leadsUsed) + leadsExtra,
            cycle_started_at: org.leads_cycle_start,
          },
          leads_storage: {
            stored: storageStored,
            cap: storageCap,
            remaining: storageCap === null ? null : Math.max(0, storageCap - storageStored),
          },
          whatsapp_campaigns: {
            used: waUsed,
            limit: waLimit,
            extra: waExtra,
            remaining: Math.max(0, waLimit - waUsed) + waExtra,
            cycle_started_at: org.whatsapp_campaign_cycle_start,
          },
        },
        rate_limits_per_minute: {
          read: rateLimits.read,
          write: rateLimits.write,
          send: rateLimits.send,
          organization: rateLimits.org,
        },
      })
    },
  }),
]
