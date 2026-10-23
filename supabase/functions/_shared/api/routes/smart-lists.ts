// Rotas de SMART LISTS (listas inteligentes) da API pública.
//
//   GET    /v1/smart-lists              -- listas da organização (paginado)
//   GET    /v1/smart-lists/:id          -- uma lista, com a contagem de leads que casam hoje
//   GET    /v1/smart-lists/:id/leads    -- os leads que casam com as regras (paginado)
//   POST   /v1/smart-lists              -- cria uma smart list (escopo smartlists:write)
//   PATCH  /v1/smart-lists/:id          -- edita nome/cor/filtros (escopo smartlists:write)
//   DELETE /v1/smart-lists/:id          -- exclui (escopo smartlists:write, só owner/admin)
//
// Criar/editar/excluir pela API espelham a UI (SmartLists.tsx, `save()`/`deleteMutation`):
// criar/editar bloqueados no plano Básico (mesma trava do trigger `enforce_smart_list_plan`,
// migrations 166/331 -- a função dispara em BEFORE INSERT OR UPDATE, migration 331 --
// checada aqui ANTES do insert/update pra devolver 402 com mensagem clara em vez de deixar
// o trigger derrubar a escrita); excluir NÃO tem trava de plano (o trigger não dispara em
// DELETE), mas é restrito a owner/admin -- a policy PERMISSIVE `smart_lists_delete_admin`
// (migration 146, reafirmada no comentário da 366: "delete já é admin/owner") só vale pra
// sessão `authenticated`. Como o gateway escreve como service_role (RLS não vale) e
// `smartlists:write` é concedido a qualquer papel (`api_profile_can_scope`, migration 626,
// usa `can_access_smart_lists`, que por padrão também é true pra member -- migration 366),
// a checagem de papel é refeita AQUI (`requireOwnerOrAdmin`, mesmo padrão de groups.ts) --
// senão um member com token teria mais poder na API do que na tela. Todas exigem a
// permissão `can_access_smart_lists` (via o escopo `smartlists:write`, migration 626 --
// mapeado pra essa permissão do lado do banco).
//
// `smart_lists` não tem índice único de nome por org (confirmado em
// `046_smart_lists.sql` e nas migrations seguintes que tocam a tabela): nomes
// duplicados são permitidos de propósito, mesmo comportamento da UI hoje.
//
// COMO A UI AVALIA AS REGRAS (src/features/smart-lists/SmartLists.tsx, `applyFilters`):
// NÃO existe RPC -- o navegador traduz cada regra em filtros do PostgREST direto na
// tabela `leads`. É o que esta rota faz (a RPC `lead_matches_smart_list_rules` é só do
// cron de campanhas recorrentes e tem diferenças sutis -- ex.: não escapa curingas do
// ILIKE --, então não é usada). Mesmo recorte do contador do card e da seleção de
// destinatários de campanha: leads da org, `status <> 'descartado'`, e fora as
// oportunidades do Radar ainda pendentes/recusadas.
//
// DECISÕES DESTA API (mais estritas que a UI, de propósito):
//   - lista SEM regras devolve 0 leads (fail-closed, igual `resolveSmartList` e ao cron;
//     o contador do card na UI mostraria todos);
//   - regra que a API não sabe avaliar (campo/operador desconhecido, valor vazio,
//     score não numérico, mais de 20 regras...) -> 422, nunca "ignora a regra" (ignorar
//     alargaria o resultado). A UI só grava regras válidas; isso só aparece se alguém
//     escreveu `filters` direto na tabela;
//   - o filtro `is_favorite` é POR USUÁRIO (tabela `lead_favorites`): a API usa os
//     favoritos do DONO DO TOKEN. Acima de 150 favoritos o filtro não é avaliado (422),
//     pra não montar uma URL gigante (a UI tem o mesmo problema: erro 414 no Kong).
//
// R1: `lead_favorites` não tem `org_id` -- a consulta é escopada por `user_id` (o dono
// do token, membro desta org) e os ids só entram num `.in('id', ...)` sobre `leads` já
// filtrado por org, então um favorito de lead de outra org nunca aparece.
//
// R6: o valor de cada regra vem do banco (jsonb gravado por membros da org), então é
// tratado como entrada não confiável: só passa por métodos tipados do PostgREST
// (`eq/neq/gte/lte/ilike`), `tags` vai como literal de array já com aspas/barras
// escapadas, e nada é interpolado em `.or()`.
//
// Colunas de `smart_lists` que NÃO saem: `org_id` (é sempre a do token). As demais
// (id, name, color, filters, created_by, created_at, updated_at) não são sensíveis.
// Leads: coluna a coluna via LEAD_SELECT (nunca `select('*')`).

import { created, deleted, isUuid, keysetOrFilter, list, ok, pageResult, parsePage } from '../http.ts'
import { mapRpcError, unwrap } from '../db-errors.ts'
import { LEAD_SELECT } from '../lead-fields.ts'
import { s } from '../validate.ts'
import {
  ApiError,
  assertCanExportLeads,
  defineRoute,
  errors,
  type ApiContext,
  type RouteDef,
  type SupabaseLike,
} from '../types.ts'

const SMART_LIST_COLUMNS = 'id,name,color,filters,created_by,created_at,updated_at'
const RADAR_GUARD = 'radar_status.is.null,radar_status.eq.aceito'
const NIL_UUID = '00000000-0000-0000-0000-000000000000'

// Mesmo valor de groups.ts -- redefinido aqui de propósito (convenção do projeto: cada
// módulo de rota é autocontido, sem um util compartilhado só pra uma regex).
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/
const HEX_COLOR_MESSAGE = 'deve ser uma cor hexadecimal no formato #RRGGBB.'

// Mesmo default da UI (`COLORS[0]` em SmartLists.tsx) e mesma forma "vazia" do
// DEFAULT da coluna `filters` no banco (046_smart_lists.sql).
const DEFAULT_COLOR = '#3B82F6'
const DEFAULT_FILTERS: Record<string, unknown> = { operator: 'AND', rules: [] }

const MAX_RULES = 20
const MAX_RULE_VALUE_LENGTH = 200
// Mesmo teto de `GET /leads?is_favorite=` (leads-db.ts, 150): os ids vão para um `.in()` na URL do PostgREST e `,`/`(` saem
// codificados (~39 caracteres por id) -- com 500 ids a URL passava de ~19 KB e o Kong respondia 414 (revisão 2026-10-03).
export const MAX_FAVORITE_IDS = 150

type RuleField =
  | 'status' | 'lead_score' | 'tags' | 'city' | 'state' | 'source'
  | 'has_email' | 'has_phone' | 'is_favorite' | 'unsubscribed_email' | 'unsubscribed_whatsapp'

export interface SmartListRule {
  field: RuleField
  op: string
  value: string
}

// Operadores válidos por campo -- espelha OP_BY_TYPE do editor da UI. Os campos
// booleanos só existem com 'eq' (o valor 'true'/'false' é que decide).
const FIELD_OPS: Record<RuleField, readonly string[]> = {
  status: ['eq', 'neq'],
  source: ['eq', 'neq'],
  lead_score: ['gte', 'lte'],
  tags: ['contains', 'not_contains'],
  city: ['contains', 'eq'],
  state: ['contains', 'eq'],
  has_email: ['eq'],
  has_phone: ['eq'],
  is_favorite: ['eq'],
  unsubscribed_email: ['eq'],
  unsubscribed_whatsapp: ['eq'],
}

const BOOLEAN_FIELDS: ReadonlySet<string> = new Set([
  'has_email', 'has_phone', 'is_favorite', 'unsubscribed_email', 'unsubscribed_whatsapp',
])

// deno-lint-ignore no-control-regex
const CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/

// ─── regras: validação ───────────────────────────────────────────────────────

function unevaluable(ruleNumber?: number): ApiError {
  return errors.unprocessable(
    'Esta smart list tem filtros que a API não consegue avaliar. Revise a lista no painel.',
    ruleNumber === undefined ? undefined : { rule: ruleNumber },
  )
}

function isValidRuleValue(field: RuleField, value: string): boolean {
  if (value.trim() === '' || value.length > MAX_RULE_VALUE_LENGTH || CONTROL_CHARS.test(value)) return false
  if (BOOLEAN_FIELDS.has(field)) return value === 'true' || value === 'false'
  if (field === 'lead_score') return Number.isFinite(Number(value))
  return true
}

function parseRule(raw: unknown, index: number): SmartListRule {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw unevaluable(index + 1)
  const { field, op, value } = raw as Record<string, unknown>
  if (typeof field !== 'string' || !Object.hasOwn(FIELD_OPS, field)) throw unevaluable(index + 1)
  const ruleField = field as RuleField
  if (typeof op !== 'string' || !FIELD_OPS[ruleField].includes(op)) throw unevaluable(index + 1)
  // A UI grava o valor como texto, mas aceita-se número cru (jsonb escrito por fora).
  const text = typeof value === 'number' ? String(value) : value
  if (typeof text !== 'string' || !isValidRuleValue(ruleField, text)) throw unevaluable(index + 1)
  return { field: ruleField, op, value: text }
}

/** Valida `filters` (jsonb da smart list). Lança 422 se qualquer coisa não puder ser avaliada com segurança. */
export function parseSmartListRules(filters: unknown): SmartListRule[] {
  if (filters === null || typeof filters !== 'object') throw unevaluable()
  const { operator, rules } = filters as { operator?: unknown; rules?: unknown }
  if (!Array.isArray(rules) || rules.length > MAX_RULES) throw unevaluable()
  // A UI só tem AND. Outro operador mudaria o resultado -- melhor recusar que errar.
  if (operator !== undefined && operator !== 'AND') throw unevaluable()
  return rules.map(parseRule)
}

// ─── regras: tradução pra filtros do PostgREST ───────────────────────────────

// LIKE/ILIKE: '%', '_' e '\' do valor do cliente são literais, não curingas.
function escapeLike(value: string): string {
  return value.replace(/[%_\\]/g, (c) => `\\${c}`)
}

// Literal de array do Postgres com UM elemento entre aspas (vírgula, chave e aspa na
// tag não quebram o parser). `.contains(col, [v])` do supabase-js NÃO faz esse quoting.
function pgArrayLiteral(value: string): string {
  return `{"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"}`
}

function applyPresence(q: SupabaseLike, column: 'email' | 'phone', present: boolean): SupabaseLike {
  return present ? q.not(column, 'is', null) : q.is(column, null)
}

function applyFavorite(q: SupabaseLike, wantFavorite: boolean, favoriteIds: readonly string[]): SupabaseLike {
  // Lista vazia vira um UUID nulo: `.in('id', [])` não é válido no PostgREST e
  // "não é favorito" com lista vazia tem que casar todo mundo.
  const ids = favoriteIds.length > 0 ? favoriteIds : [NIL_UUID]
  return wantFavorite ? q.in('id', ids) : q.not('id', 'in', `(${ids.join(',')})`)
}

function applyRule(q: SupabaseLike, rule: SmartListRule, favoriteIds: readonly string[]): SupabaseLike {
  const { field, op, value } = rule
  switch (field) {
    case 'lead_score':
      return op === 'gte' ? q.gte('lead_score', Number(value)) : q.lte('lead_score', Number(value))
    case 'status':
    case 'source':
      return op === 'eq' ? q.eq(field, value) : q.neq(field, value)
    case 'tags':
      return op === 'contains' ? q.filter('tags', 'cs', pgArrayLiteral(value)) : q.not('tags', 'cs', pgArrayLiteral(value))
    case 'city':
    case 'state':
      return q.ilike(field, op === 'contains' ? `%${escapeLike(value)}%` : escapeLike(value))
    case 'has_email':
      return applyPresence(q, 'email', value === 'true')
    case 'has_phone':
      return applyPresence(q, 'phone', value === 'true')
    case 'is_favorite':
      return applyFavorite(q, value === 'true', favoriteIds)
    case 'unsubscribed_email':
    case 'unsubscribed_whatsapp':
      return q.eq(field, value === 'true')
  }
}

/** Aplica todas as regras (AND) a uma query sobre `leads`. Exportada pra outros módulos reusarem. */
export function applySmartListRules(
  query: SupabaseLike,
  rules: readonly SmartListRule[],
  favoriteIds: readonly string[] = [],
): SupabaseLike {
  return rules.reduce((q, rule) => applyRule(q, rule, favoriteIds), query)
}

// ─── acesso a dados ──────────────────────────────────────────────────────────

interface SmartListRow {
  id: string
  name: string
  color: string
  filters: unknown
  created_by: string | null
  created_at: string
  updated_at: string
}

async function loadSmartList(ctx: ApiContext, rawId: string): Promise<SmartListRow> {
  if (!isUuid(rawId)) throw errors.invalid('ID da smart list inválido.')
  const row = unwrap(
    await ctx.sb.from('smart_lists').select(SMART_LIST_COLUMNS).eq('id', rawId).eq('org_id', ctx.orgId).maybeSingle(),
  ) as SmartListRow | null
  if (!row) throw errors.notFound('Smart list')
  return row
}

/**
 * Mesma trava do trigger `enforce_smart_list_plan` (migrations 166/331), chamada
 * antes de ler o corpo e antes de qualquer escrita nos caminhos de create/update
 * (no update roda DEPOIS do `loadSmartList` -- ver handleUpdate -- pra manter o 404
 * de org errada na frente, mas sempre antes do `ctx.body()`/`update()`).
 * Devolve 402 com mensagem clara em vez de deixar o trigger falhar com um erro genérico.
 */
function assertSmartListsPlanAllowed(ctx: ApiContext): void {
  if (ctx.plan === 'basico') {
    throw errors.planLimit('Smart Lists não estão disponíveis no plano Básico. Faça upgrade para o plano Starter ou superior.')
  }
}

/**
 * Paridade com a policy PERMISSIVE `smart_lists_delete_admin` (migration 146) e
 * com o botão de excluir da UI (SmartLists.tsx, `isAdmin`): só owner/admin. Essa
 * policy só vale pra sessão `authenticated` -- o gateway escreve como service_role
 * (RLS não vale) e `smartlists:write` é concedido a qualquer papel
 * (`can_access_smart_lists` é true por padrão pra member também, migration 366),
 * então a checagem é refeita aqui. Mesmo padrão de `requireOwnerOrAdmin` em
 * groups.ts.
 */
async function requireOwnerOrAdmin(ctx: ApiContext): Promise<void> {
  const profile = unwrap(
    await ctx.sb.from('profiles').select('role').eq('id', ctx.userId).eq('org_id', ctx.orgId).maybeSingle(),
  ) as { role: string } | null
  if (!profile || (profile.role !== 'owner' && profile.role !== 'admin')) {
    throw errors.forbidden('Apenas proprietários e administradores podem excluir smart lists.')
  }
}

// Só busca favoritos se alguma regra usa `is_favorite` (evita uma consulta à toa).
async function loadFavoriteIds(ctx: ApiContext, rules: readonly SmartListRule[]): Promise<string[]> {
  if (!rules.some((rule) => rule.field === 'is_favorite')) return []
  const rows = (unwrap(
    await ctx.sb.from('lead_favorites').select('lead_id').eq('user_id', ctx.userId).limit(MAX_FAVORITE_IDS + 1),
  ) ?? []) as Array<{ lead_id: string }>
  if (rows.length > MAX_FAVORITE_IDS) {
    throw errors.unprocessable(`O filtro Favorito não pode ser avaliado pela API com mais de ${MAX_FAVORITE_IDS} favoritos.`)
  }
  // Os ids entram numa string de filtro (`not.in.(...)`): só passam UUIDs de verdade.
  return rows.map((row) => row.lead_id).filter(isUuid)
}

// SÍNCRONA de propósito: devolve o builder (um thenable) pra quem chama encadear
// order/limit. Numa função `async` o thenable seria resolvido antes da hora.
function matchingLeads(
  ctx: ApiContext,
  rules: readonly SmartListRule[],
  favoriteIds: readonly string[],
  columns: string,
  options?: { count: 'exact'; head: true },
): SupabaseLike {
  const base = ctx.sb.from('leads').select(columns, options)
    .eq('org_id', ctx.orgId)
    .neq('status', 'descartado')
    .or(RADAR_GUARD)
    // LGPD: lead anonimizado não entra na lista (GET /leads já o esconde; antes a contagem e a lista o incluíam).
    .is('lgpd_erased_at', null)
  return applySmartListRules(base, rules, favoriteIds)
}

/** Nº de leads que casam hoje; null se a lista tem regra que a API não consegue avaliar. */
async function countMatchingLeads(ctx: ApiContext, filters: unknown): Promise<number | null> {
  try {
    const rules = parseSmartListRules(filters)
    if (rules.length === 0) return 0
    const favoriteIds = await loadFavoriteIds(ctx, rules)
    const res = await matchingLeads(ctx, rules, favoriteIds, 'id', { count: 'exact', head: true })
    if (res.error) throw mapRpcError(res.error)
    return Number(res.count ?? 0)
  } catch (error) {
    if (error instanceof ApiError && error.status === 422) return null
    throw error
  }
}

// ─── criação ─────────────────────────────────────────────────────────────────

const createSchema = s.object({
  name: s.string({ min: 2, max: 50 }),
  color: s.string({ pattern: HEX_COLOR_RE, patternMessage: HEX_COLOR_MESSAGE }).optional(),
  // Validação de FORMA (objeto, não array/null, sem NUL/chave de protótipo) só --
  // `parseSmartListRules` faz a validação de NEGÓCIO (campo/operador conhecido,
  // valor no formato certo) logo abaixo, antes do insert.
  filters: s.json().optional(),
})

// Mesmos campos do create, todos opcionais (PATCH parcial). Mesma observação do
// create: `filters` aqui só valida a FORMA; `parseSmartListRules` valida o
// CONTEÚDO antes do update.
const updateSchema = s.object({
  name: s.string({ min: 2, max: 50 }).optional(),
  color: s.string({ pattern: HEX_COLOR_RE, patternMessage: HEX_COLOR_MESSAGE }).optional(),
  filters: s.json().optional(),
})

// ─── handlers ────────────────────────────────────────────────────────────────

async function handleList(ctx: ApiContext) {
  const page = parsePage(ctx.query)
  let query = ctx.sb.from('smart_lists').select(SMART_LIST_COLUMNS)
    .eq('org_id', ctx.orgId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(page.limit + 1)
  if (page.cursor) query = query.or(keysetOrFilter(page.cursor))

  const rows = (unwrap(await query) ?? []) as SmartListRow[]
  const { items, nextCursor } = pageResult(rows, page.limit)
  return list(items, { nextCursor })
}

async function handleDetail(ctx: ApiContext) {
  const smartList = await loadSmartList(ctx, ctx.params.id)
  return ok({ ...smartList, lead_count: await countMatchingLeads(ctx, smartList.filters) })
}

async function handleLeads(ctx: ApiContext) {
  assertCanExportLeads(ctx)
  const page = parsePage(ctx.query)
  const smartList = await loadSmartList(ctx, ctx.params.id)
  const rules = parseSmartListRules(smartList.filters)
  // Fail-closed: lista sem regra não vira "a organização inteira".
  if (rules.length === 0) return list([], { nextCursor: null })

  const favoriteIds = await loadFavoriteIds(ctx, rules)
  let query = matchingLeads(ctx, rules, favoriteIds, LEAD_SELECT)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(page.limit + 1)
  if (page.cursor) query = query.or(keysetOrFilter(page.cursor))

  const rows = (unwrap(await query) ?? []) as Array<{ id: string; created_at: string }>
  const { items, nextCursor } = pageResult(rows, page.limit)
  return list(items, { nextCursor })
}

async function handleCreate(ctx: ApiContext) {
  assertSmartListsPlanAllowed(ctx)
  const body = createSchema.parse(await ctx.body())
  // Mesma função que o GET usa pra avaliar as regras: garante que a API nunca cria
  // uma smart list que ela mesma não saiba ler depois (422 -- campo/operador
  // desconhecido, valor fora do formato etc. -- ANTES de qualquer insert). O que é
  // GRAVADO é o resultado NORMALIZADO de parseSmartListRules, nunca o `body.filters`
  // cru do cliente: `parseRule` aceita um `value` numérico cru (linha ~151) e, se esse
  // número fosse persistido como veio, quebraria `escapeLike` (`v.replace(...)`) na UI
  // (SmartLists.tsx) ao reabrir a lista -- mesma forma que a própria UI grava
  // (SmartLists.tsx:474: `{ operator: 'AND', rules }`).
  const filters = { operator: 'AND' as const, rules: parseSmartListRules(body.filters ?? DEFAULT_FILTERS) }

  const row = unwrap(
    await ctx.sb.from('smart_lists').insert({
      org_id: ctx.orgId,
      created_by: ctx.userId,
      name: body.name,
      color: body.color ?? DEFAULT_COLOR,
      filters,
    }).select(SMART_LIST_COLUMNS).single(),
  ) as SmartListRow

  ctx.audit({ action: 'smart_list_created', entityName: row.name, metadata: { smart_list_id: row.id } })
  // Calculado como no GET /smart-lists/:id -- nunca um 0 fixo: o corpo de criação já
  // pode vir com regras que casam leads existentes agora mesmo. O INSERT acima já
  // comitou -- qualquer falha aqui (não só a 422 que countMatchingLeads já trata, ex.:
  // timeout contando leads de uma org grande) NUNCA pode virar um 5xx pra uma criação
  // que já teve sucesso: devolveria erro pra uma lista que na verdade já existe e,
  // como só respostas 2xx guardam a Idempotency-Key (ver http.ts), um retry criaria
  // uma SEGUNDA lista duplicada. `null` é o mesmo sentinel de "não deu pra contar" já
  // usado no resto deste arquivo.
  let leadCount: number | null
  try {
    leadCount = await countMatchingLeads(ctx, row.filters)
  } catch {
    leadCount = null
  }
  return created({ ...row, lead_count: leadCount })
}

async function handleUpdate(ctx: ApiContext) {
  // Carrega ANTES de qualquer outra checagem: devolve 404 tanto pra id inexistente
  // quanto pra id de outra org, sem distinguir os dois casos pra quem chama.
  const smartList = await loadSmartList(ctx, ctx.params.id)
  // Mesma trava do create (handleCreate): uma org pode ter criado a smart list
  // antes de um downgrade pro Básico -- editar continua bloqueado, igual criar.
  assertSmartListsPlanAllowed(ctx)
  const body = updateSchema.parse(await ctx.body())
  if (Object.keys(body).length === 0) throw errors.invalid('Envie ao menos um campo para alterar.')
  // Mesma validação de negócio do create, ANTES de tocar o banco: nunca grava um
  // filtro que a própria API não saiba reavaliar depois (GET /smart-lists/:id,
  // /leads). O que é gravado é o resultado NORMALIZADO de parseSmartListRules, nunca
  // o `body.filters` cru do cliente -- mesmo motivo do create (ver handleCreate).
  const patch: Record<string, unknown> = { ...body, updated_at: new Date().toISOString() }
  if (body.filters !== undefined) {
    patch.filters = { operator: 'AND' as const, rules: parseSmartListRules(body.filters) }
  }

  unwrap(
    await ctx.sb.from('smart_lists').update(patch).eq('id', smartList.id).eq('org_id', ctx.orgId),
  )

  const updated = await loadSmartList(ctx, smartList.id)
  ctx.audit({
    action: 'smart_list_updated',
    entityName: updated.name,
    metadata: { smart_list_id: smartList.id, changed: Object.keys(body) },
  })
  return ok(updated)
}

async function handleDelete(ctx: ApiContext) {
  // Carrega ANTES de qualquer outra checagem (mesmo padrão de handleUpdate): devolve
  // 404 tanto pra id inexistente quanto pra id de outra org, sem distinguir os dois
  // casos pra quem chama -- e sem revelar a um não-admin se o id existe ou não.
  const smartList = await loadSmartList(ctx, ctx.params.id)
  await requireOwnerOrAdmin(ctx)

  // Diferente de groups.ts: não há checagem de recorrência aqui -- o CHECK
  // `campaign_schedules_audience_shape` exige `audience_filters` preenchido pro
  // branch 'smart_list', não `audience_smart_list_id` (a FK é ON DELETE SET NULL e
  // `audience_filters` é um snapshot congelado das regras, nunca relido da smart
  // list ao vivo -- ver 451_campaign_schedule_audience_and_materialize.sql).
  // Excluir uma smart list usada por uma campanha recorrente não viola constraint
  // nenhuma: a recorrência continua rodando com o snapshot que já tinha.
  const removed = unwrap(
    await ctx.sb.from('smart_lists').delete().eq('id', smartList.id).eq('org_id', ctx.orgId).select('id'),
  ) as unknown[] | null
  // Corrida: a lista foi apagada entre o load acima e este DELETE.
  if (!removed || removed.length === 0) throw errors.notFound('Smart list')

  ctx.audit({ action: 'smart_list_deleted', entityName: smartList.name, metadata: { smart_list_id: smartList.id } })
  return deleted(smartList.id)
}

export const smartListRoutes: RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/smart-lists',
    scope: 'smartlists:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Lista as smart lists da organização (mais recentes primeiro)',
    handler: handleList,
  }),

  defineRoute({
    method: 'GET',
    path: '/smart-lists/:id',
    scope: 'smartlists:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Detalhe de uma smart list: regras e quantidade de leads que casam hoje',
    handler: handleDetail,
  }),

  defineRoute({
    method: 'GET',
    path: '/smart-lists/:id/leads',
    scope: 'smartlists:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Leads que casam com as regras da smart list (mais recentes primeiro, paginado). Exige que o dono do token possa exportar leads',
    handler: handleLeads,
  }),

  defineRoute({
    method: 'POST',
    path: '/smart-lists',
    scope: 'smartlists:write',
    rateClass: 'write',
    idempotency: 'optional',
    summary: 'Cria uma smart list (bloqueado no plano Básico)',
    handler: handleCreate,
  }),

  defineRoute({
    method: 'PATCH',
    path: '/smart-lists/:id',
    scope: 'smartlists:write',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Altera nome, cor ou filtros de uma smart list (bloqueado no plano Básico)',
    handler: handleUpdate,
  }),

  defineRoute({
    method: 'DELETE',
    path: '/smart-lists/:id',
    scope: 'smartlists:write',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Exclui uma smart list (apenas proprietários e administradores)',
    handler: handleDelete,
  }),
]
