// WhatsApp pela API pública, SOMENTE LEITURA: conexões (instâncias) e templates da
// organização. Criar/conectar/apagar conexão e criar/editar template exigem fluxos
// que lidam com credenciais (QR code, Embedded Signup da Meta, token no Vault) e
// ficam só no app -- nenhum segredo atravessa esta API.
//
// Toda query filtra por org_id (ctx.sb é service_role e bypassa RLS). Listas
// pequenas por desenho (conexões: teto de poucas por plano) devolvem tudo sem
// cursor; templates podem passar de centenas (importados da Meta) e paginam.

import { isUuid, keysetOrFilter, list, ok, pageResult, parsePage } from '../http.ts'
import { unwrap } from '../db-errors.ts'
import { s } from '../validate.ts'
import { defineRoute, errors, type ApiContext, type ApiResult, type RouteDef } from '../types.ts'

const INSTANCE_PROVIDERS = ['evolution', 'meta_official'] as const
const INSTANCE_STATUSES = ['disconnected', 'qr_pending', 'connected', 'error'] as const
const TEMPLATE_STATUSES = ['draft', 'pending', 'approved', 'rejected', 'paused', 'disabled'] as const
const TEMPLATE_CATEGORIES = ['MARKETING', 'UTILITY', 'AUTHENTICATION'] as const

/** Teto defensivo da lista de conexões (o plano já limita a poucas; isto só protege de lixo). */
const MAX_INSTANCES = 100

// WHITELIST de whatsapp_instances. FORA, e por quê:
//   evolution_key, evolution_url, evolution_vault_id -- credencial/endereço da Evolution
//   meta_access_token, meta_token_vault_id, meta_token_expires_at -- token da Meta e seu ciclo de vida
//   meta_register_pin   -- PIN de verificação em duas etapas do número (segredo)
//   webhook_secret, webhook_registered -- segredo/estado do webhook de entrada
//   qr_code             -- pareamento do WhatsApp (equivale a uma senha enquanto válido)
//   waba_id, phone_number_id -- ids da Meta: só servem pra chamar a Graph API, sem uso nesta API
//   waba_currency, waba_health -- diagnóstico interno da conta Meta
//   consec_send_failures, interactive_consec_degradations, evolution_not_found_since -- contadores internos
//   org_id              -- já é a organização do token
// `instance_name` e `display_name` são LIDOS só pra montar `name` (ver toPublicInstance):
// em conexão Meta o instance_name embute o phone_number_id, então não sai.
const INSTANCE_COLUMNS = [
  'id', 'instance_name', 'display_name', 'provider', 'status',
  'phone_number', 'display_phone_number', 'connected_at', 'created_at',
  'risk_profile', 'throttle_reason', 'throttle_until', 'groups_synced_at',
  'quality_rating', 'messaging_limit_tier', 'is_on_biz_app',
  'billing_status', 'billing_checked_at',
].join(',')

// WHITELIST de whatsapp_templates. FORA: org_id (já é a do token); meta_template_id (id do
// template na Meta -- alvo de chamada à Graph API); media_assets (caminhos internos do
// storage das mídias de header/carrossel). Em `components` também saem os
// `example.header_handle` (handle de upload da Meta, assinado) -- ver stripMetaHandles.
const TEMPLATE_COLUMNS = [
  'id', 'instance_id', 'name', 'language', 'category', 'status',
  'rejection_reason', 'rejection_recommendation', 'components', 'variable_map', 'parameter_format',
  'source', 'created_at', 'synced_at', 'last_edited_at', 'appeal_requested_at',
].join(',')

const instanceFilterSchema = s.object({
  provider: s.enum(INSTANCE_PROVIDERS).optional(),
  status: s.enum(INSTANCE_STATUSES).optional(),
})

const templateFilterSchema = s.object({
  status: s.enum(TEMPLATE_STATUSES).optional(),
  category: s.enum(TEMPLATE_CATEGORIES).optional(),
  instance_id: s.uuid().optional(),
})

function requireUuid(value: string, what: string): string {
  if (!isUuid(value)) throw errors.invalid(`${what} inválido.`)
  return value
}

function pickParams(query: URLSearchParams, keys: readonly string[]): Record<string, string | undefined> {
  return Object.fromEntries(keys.map((key) => [key, query.get(key) ?? undefined]))
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// ─── conexões ────────────────────────────────────────────────────────────────

interface InstanceRow extends Record<string, unknown> {
  instance_name: string
  display_name: string | null
  provider: string
}

/** `name`: o apelido que o usuário deu (display_name) ou, em conexão Evolution, o nome da instância. */
function toPublicInstance(row: InstanceRow): Record<string, unknown> {
  const { instance_name: instanceName, display_name: displayName, ...rest } = row
  const name = displayName ?? (row.provider === 'meta_official' ? null : instanceName)
  return { ...rest, name }
}

async function listInstances(ctx: ApiContext): Promise<ApiResult> {
  const filters = instanceFilterSchema.parse(pickParams(ctx.query, ['provider', 'status']))
  let query = ctx.sb.from('whatsapp_instances').select(INSTANCE_COLUMNS).eq('org_id', ctx.orgId)
  if (filters.provider) query = query.eq('provider', filters.provider)
  if (filters.status) query = query.eq('status', filters.status)
  query = query.order('created_at', { ascending: true }).order('id', { ascending: true }).limit(MAX_INSTANCES)

  const rows = unwrap(await query) as InstanceRow[]
  return list(rows.map(toPublicInstance), { nextCursor: null })
}

async function getInstance(ctx: ApiContext): Promise<ApiResult> {
  const id = requireUuid(ctx.params.id, 'ID da conexão')
  const row = unwrap(
    await ctx.sb.from('whatsapp_instances').select(INSTANCE_COLUMNS).eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
  ) as InstanceRow | null
  if (!row) throw errors.notFound('Conexão')
  return ok(toPublicInstance(row))
}

// ─── templates ───────────────────────────────────────────────────────────────

/**
 * Remove `header_handle` (handle de upload de mídia da Meta, com assinatura embutida) de
 * qualquer profundidade -- cobre o header do template e o header de cada card do
 * carrossel -- e descarta o `example` que ficou vazio por causa disso. Devolve cópia nova.
 */
function stripMetaHandles(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripMetaHandles)
  if (!isPlainObject(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value)) {
    if (key === 'header_handle') continue
    const cleaned = stripMetaHandles(child)
    if (key === 'example' && isPlainObject(cleaned) && Object.keys(cleaned).length === 0) continue
    out[key] = cleaned
  }
  return out
}

function toPublicTemplate(row: Record<string, unknown>): Record<string, unknown> {
  return { ...row, components: stripMetaHandles(row.components) }
}

async function listTemplates(ctx: ApiContext): Promise<ApiResult> {
  const page = parsePage(ctx.query)
  const filters = templateFilterSchema.parse(pickParams(ctx.query, ['status', 'category', 'instance_id']))

  let query = ctx.sb.from('whatsapp_templates').select(TEMPLATE_COLUMNS).eq('org_id', ctx.orgId)
  if (filters.status) query = query.eq('status', filters.status)
  if (filters.category) query = query.eq('category', filters.category)
  // instance_id de outra org simplesmente não casa: o eq('org_id') acima continua valendo (AND).
  if (filters.instance_id) query = query.eq('instance_id', filters.instance_id)
  query = query.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(page.limit + 1)
  if (page.cursor) query = query.or(keysetOrFilter(page.cursor))

  const rows = unwrap(await query) as Array<Record<string, unknown> & { id: string; created_at: string }>
  const { items, nextCursor } = pageResult(rows, page.limit)
  return list(items.map(toPublicTemplate), { nextCursor })
}

async function getTemplate(ctx: ApiContext): Promise<ApiResult> {
  const id = requireUuid(ctx.params.id, 'ID do template')
  const row = unwrap(
    await ctx.sb.from('whatsapp_templates').select(TEMPLATE_COLUMNS).eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
  ) as Record<string, unknown> | null
  if (!row) throw errors.notFound('Template')
  return ok(toPublicTemplate(row))
}

export const whatsappRoutes: RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/whatsapp/instances',
    scope: 'whatsapp:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Lista as conexões de WhatsApp da organização (filtros: provider, status), sem credenciais',
    handler: listInstances,
  }),

  defineRoute({
    method: 'GET',
    path: '/whatsapp/instances/:id',
    scope: 'whatsapp:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Detalhe de uma conexão de WhatsApp (status, qualidade, limites), sem credenciais',
    handler: getInstance,
  }),

  defineRoute({
    method: 'GET',
    path: '/templates',
    scope: 'templates:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Lista os templates de WhatsApp oficial (filtros: status, category, instance_id)',
    handler: listTemplates,
  }),

  defineRoute({
    method: 'GET',
    path: '/templates/:id',
    scope: 'templates:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Detalhe de um template de WhatsApp oficial, com componentes e variáveis',
    handler: getTemplate,
  }),
]
