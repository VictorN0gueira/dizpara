// Rotas de FORMULÁRIOS de captura (tabela capture_forms) da API pública.
//
// PARIDADE COM A UI (src/features/forms/Forms.tsx e CaptureFormPublic.tsx):
//   - o limite de formulários por plano é do BANCO (trigger check_capture_form_limit,
//     BEFORE INSERT): este módulo só traduz o erro `FORM_LIMIT_REACHED` em 402.
//   - as regras de campo espelham o editor da UI (chaves reservadas name/email/phone
//     com tipo fixo, opções obrigatórias em select/multiple_choice, max_length por
//     tipo, teto de 30 campos = MAX_FIELDS_COUNT de submit-capture-form) -- só que
//     aqui violação é 400 explícito, nunca "corrigida em silêncio" como a UI faz.
//   - enviar uma resposta REUSA a Edge Function `submit-capture-form` (validação
//     por tipo, dedup, teto de base da migration 296, eventos de automação,
//     submit_count). A rota nunca grava em `leads` por conta própria.
//
// COLUNAS QUE FICAM DE FORA (R13):
//   capture_forms: `org_id` (implícito no token). Nada mais é sensível; `created_by`
//     sai pelo mesmo critério de `leads.created_by` (id de membro da própria org).
//   form_events: não é exposta (funil por sessão; contar visitas distintas exigiria
//     uma RPC de agregação que não existe -- fica fora desta versão).
//   leads (em /submissions): só id, nome, e-mail, telefone, status, custom_fields e
//     consent_given/consent_at. NUNCA consent_ip, consent_user_agent e
//     consent_notice_version (evidência LGPD do titular).

import { accepted, created, deleted, isUuid, keysetOrFilter, list, ok, pageResult, parsePage } from '../http.ts'
import { mapRpcError, type PgError, unwrap } from '../db-errors.ts'
import { type Infer, s } from '../validate.ts'
import {
  ApiError,
  type ApiContext,
  type ApiResult,
  assertCanExportLeads,
  defineRoute,
  errors,
  type RouteDef,
} from '../types.ts'

// ─── constantes ──────────────────────────────────────────────────────────────

const SLUG_RE = /^[a-z0-9-]{1,80}$/
// Mesma regex que submit-capture-form aplica às chaves enviadas pelo visitante:
// um formulário com chave fora disso rejeitaria TODA submissão.
const FIELD_KEY_RE = /^[a-zA-Z0-9_-]{1,50}$/
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
// deno-lint-ignore no-control-regex
const CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/

/** Espelho de MAX_FIELDS_COUNT em submit-capture-form: acima disso toda submissão é recusada. */
const MAX_FORM_FIELDS = 30
const MAX_TEXT_LENGTH = 5000 // teto do editor pra type 'text'
const MAX_TEXTAREA_LENGTH = 20_000 // teto do editor pra type 'textarea'
const ANSWER_VALUE_MAX = 20_000 // teto cego por resposta em submit-capture-form
const SLUG_RETRIES = 3

const FORM_COLUMNS = [
  'id', 'slug', 'title', 'subtitle', 'description', 'fields', 'theme_color', 'background_color',
  'button_text', 'active', 'confirmation_message', 'redirect_url', 'layout', 'submit_count',
  'created_by', 'created_at', 'updated_at',
].join(',')

const SUBMISSION_COLUMNS = 'id,name,email,phone,status,custom_fields,consent_given,consent_at,created_at'

const FIELD_TYPES = [
  'text', 'email', 'phone', 'textarea', 'select', 'number',
  'rating', 'multiple_choice', 'yes_no', 'date',
] as const
type FieldType = typeof FIELD_TYPES[number]

// Chaves que submit-capture-form lê direto para as colunas do lead (nome/e-mail/telefone).
// Map (não objeto) pra uma chave como "constructor" não achar propriedade do protótipo.
const RESERVED_KEY_TYPES = new Map<string, FieldType>([
  ['name', 'text'],
  ['email', 'email'],
  ['phone', 'phone'],
])

// ─── schemas de entrada ──────────────────────────────────────────────────────

const fieldSchema = s.object({
  key: s.string({
    min: 1,
    max: 50,
    pattern: FIELD_KEY_RE,
    patternMessage: 'use só letras, números, "_" e "-" (até 50 caracteres).',
  }),
  label: s.string({ min: 1, max: 300 }),
  type: s.enum(FIELD_TYPES),
  required: s.boolean().optional(),
  options: s.array(s.string({ min: 1, max: 200 }), { min: 1, max: 50 }).optional(),
  placeholder: s.string({ max: 300 }).optional(),
  description: s.string({ max: 1000 }).optional(),
  scale: s.integer({ min: 5, max: 10 }).optional(),
  multi_select: s.boolean().optional(),
  max_length: s.integer({ min: 1, max: MAX_TEXTAREA_LENGTH }).optional(),
})
type FormField = Infer<typeof fieldSchema>

// Cores vão direto num `style` da página pública: só hex, nunca `url(...)`/expressões.
const colorSchema = s.string({ pattern: HEX_COLOR_RE, patternMessage: 'deve ser uma cor hexadecimal (ex.: #0A0A93).' })

const slugSchema = s.string({
  pattern: SLUG_RE,
  patternMessage: 'use só letras minúsculas, números e "-" (1 a 80 caracteres).',
})

const settingsShape = {
  subtitle: s.string({ max: 200 }).nullable().optional(),
  description: s.string({ max: 2000 }).nullable().optional(),
  theme_color: colorSchema.optional(),
  background_color: colorSchema.optional(),
  button_text: s.string({ min: 1, max: 100 }).optional(),
  confirmation_message: s.string({ min: 1, max: 1000 }).optional(),
  redirect_url: s.url().nullable().optional(),
  fields: s.array(fieldSchema, { min: 1, max: MAX_FORM_FIELDS }).optional(),
  layout: s.enum(['classic', 'step'] as const).optional(),
  active: s.boolean().optional(),
}

// `submit_count`, `org_id`, `created_by` etc. NÃO entram: whitelist estrita (R6).
const createSchema = s.object({
  title: s.string({ min: 1, max: 200 }),
  slug: slugSchema.optional(),
  ...settingsShape,
})

const updateSchema = s.object({
  title: s.string({ min: 1, max: 200 }).optional(),
  slug: slugSchema.optional(),
  ...settingsShape,
})
type FormInput = Infer<typeof updateSchema>

const listQuerySchema = s.object({ active: s.boolean({ coerce: true }).optional() })

const submissionSchema = s.object({
  // Objeto chave -> texto. O conteúdo é validado campo a campo em parseAnswers().
  fields: s.json({ maxBytes: 650_000 }),
  consent_given: s.boolean(),
  consent_notice_version: s.string({ max: 40 }).optional(),
})

// ─── regras de campo (espelho do editor da UI) ───────────────────────────────

interface Issue {
  field: string
  message: string
}

function typeIssues(f: FormField, p: string): Issue[] {
  const reserved = RESERVED_KEY_TYPES.get(f.key)
  if (reserved && f.type !== reserved) {
    return [{ field: `${p}.type`, message: `o campo "${f.key}" é reservado e precisa ser do tipo "${reserved}".` }]
  }
  // submit-capture-form só extrai e-mail/telefone pela CHAVE; um campo "email" com outra
  // chave jogaria o valor em custom_fields e nunca em leads.email.
  if (!reserved && (f.type === 'email' || f.type === 'phone')) {
    return [{ field: `${p}.type`, message: `o tipo "${f.type}" só vale para o campo de chave "${f.type}".` }]
  }
  return []
}

function optionIssues(f: FormField, p: string): Issue[] {
  const takesOptions = f.type === 'select' || f.type === 'multiple_choice'
  if (!takesOptions) {
    return f.options ? [{ field: `${p}.options`, message: 'só vale para campos select e multiple_choice.' }] : []
  }
  const options = f.options ?? []
  if (options.length === 0) return [{ field: `${p}.options`, message: 'informe ao menos 1 opção.' }]
  const issues: Issue[] = []
  if (new Set(options).size !== options.length) {
    issues.push({ field: `${p}.options`, message: 'não pode ter opções repetidas.' })
  }
  // multiple_choice chega como "a|b|c": uma opção com "|" nunca casaria na validação.
  if (f.type === 'multiple_choice' && options.some((o) => o.includes('|'))) {
    issues.push({ field: `${p}.options`, message: 'em multiple_choice, as opções não podem conter "|".' })
  }
  return issues
}

function limitIssues(f: FormField, p: string): Issue[] {
  const issues: Issue[] = []
  if (f.scale !== undefined) {
    if (f.type !== 'rating') issues.push({ field: `${p}.scale`, message: 'só vale para campos rating.' })
    else if (f.scale !== 5 && f.scale !== 10) issues.push({ field: `${p}.scale`, message: 'deve ser 5 (estrelas) ou 10 (NPS 0-10).' })
  }
  if (f.multi_select !== undefined && f.type !== 'multiple_choice') {
    issues.push({ field: `${p}.multi_select`, message: 'só vale para campos multiple_choice.' })
  }
  if (f.max_length !== undefined) {
    if (f.type !== 'text' && f.type !== 'textarea') {
      issues.push({ field: `${p}.max_length`, message: 'só vale para campos text e textarea.' })
    } else if (f.max_length > (f.type === 'text' ? MAX_TEXT_LENGTH : MAX_TEXTAREA_LENGTH)) {
      issues.push({ field: `${p}.max_length`, message: `no máximo ${f.type === 'text' ? MAX_TEXT_LENGTH : MAX_TEXTAREA_LENGTH} para ${f.type}.` })
    }
  }
  return issues
}

/** Regras que dependem de mais de um atributo (ou de mais de um campo). Lança 400 com todas as violações. */
function assertFieldRules(fields: FormField[]): void {
  const issues: Issue[] = []
  const seen = new Set<string>()
  fields.forEach((f, i) => {
    const p = `fields[${i}]`
    if (seen.has(f.key)) issues.push({ field: `${p}.key`, message: `a chave "${f.key}" está repetida.` })
    seen.add(f.key)
    issues.push(...typeIssues(f, p), ...optionIssues(f, p), ...limitIssues(f, p))
  })
  if (issues.length > 0) throw errors.invalid('Um ou mais campos são inválidos.', issues)
}

/** Forma gravada no banco: só atributos que fazem sentido pro tipo, sem chaves vazias. */
function toStoredField(f: FormField): Record<string, unknown> {
  return {
    key: f.key,
    label: f.label,
    type: f.type,
    required: f.required ?? false,
    ...(f.options ? { options: f.options } : {}),
    ...(f.placeholder ? { placeholder: f.placeholder } : {}),
    ...(f.description ? { description: f.description } : {}),
    ...(f.scale !== undefined ? { scale: f.scale } : {}),
    ...(f.multi_select !== undefined ? { multi_select: f.multi_select } : {}),
    ...(f.max_length !== undefined ? { max_length: f.max_length } : {}),
  }
}

// ─── saída ───────────────────────────────────────────────────────────────────

type Row = Record<string, unknown>
type PagedRow = Row & { id: string; created_at: string }

function isRecord(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Campo como a API devolve: descarta atributos que não se aplicam ao tipo. A UI
 * deixa sobras no JSON ao trocar o tipo de um campo (ex.: `options` num campo que
 * virou texto); sem esta limpeza, GET -> PATCH do mesmo corpo falharia na validação.
 */
function publicField(raw: Row): Row {
  const type = String(raw.type)
  const options = Array.isArray(raw.options)
    ? raw.options.filter((o): o is string => typeof o === 'string' && o.trim() !== '')
    : []
  return {
    key: raw.key,
    label: raw.label,
    type,
    required: raw.required === true,
    ...((type === 'select' || type === 'multiple_choice') && options.length > 0 ? { options } : {}),
    ...(typeof raw.placeholder === 'string' && raw.placeholder ? { placeholder: raw.placeholder } : {}),
    ...(typeof raw.description === 'string' && raw.description ? { description: raw.description } : {}),
    ...(type === 'rating' && (raw.scale === 5 || raw.scale === 10) ? { scale: raw.scale } : {}),
    ...(type === 'multiple_choice' && typeof raw.multi_select === 'boolean' ? { multi_select: raw.multi_select } : {}),
    ...((type === 'text' || type === 'textarea') && typeof raw.max_length === 'number' ? { max_length: raw.max_length } : {}),
  }
}

function publicForm(row: Row): Row {
  const fields = Array.isArray(row.fields) ? row.fields.filter(isRecord).map(publicField) : []
  return { ...row, fields }
}

/** Uma "submissão" é o lead que o formulário gerou (a UI também mostra "leads únicos"). */
function publicSubmission(row: Row): Row {
  return {
    lead_id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    status: row.status,
    // Respostas dos campos que não são nome/e-mail/telefone (+ `mensagem_formulario`).
    // São o custom_fields ATUAL do lead: se alguém o editou depois, reflete a edição.
    custom_fields: row.custom_fields ?? {},
    consent_given: row.consent_given,
    consent_at: row.consent_at,
    created_at: row.created_at,
  }
}

// ─── helpers de banco ────────────────────────────────────────────────────────

function requireUuid(value: string, what: string): string {
  if (!isUuid(value)) throw errors.invalid(`${what} inválido.`)
  return value
}

async function findForm(ctx: ApiContext, id: string, columns: string): Promise<Row> {
  const row = unwrap(
    await ctx.sb.from('capture_forms').select(columns).eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
  ) as Row | null
  if (!row) throw errors.notFound('Formulário')
  return row
}

/** O trigger de limite levanta `FORM_LIMIT_REACHED` (P0001): sem este caso viraria um 400 com texto interno. */
function mapFormWriteError(error: PgError): ApiError {
  if ((error.message ?? '').includes('FORM_LIMIT_REACHED')) {
    return errors.planLimit('Limite de formulários do seu plano atingido. Faça upgrade para criar mais.', {
      limit: 'capture_forms',
    })
  }
  if (error.code === '23505') return errors.conflict('Este slug já está em uso. Escolha outro.')
  return mapRpcError(error)
}

/** Colunas a gravar a partir do corpo (só o que foi enviado). '' em subtítulo/descrição vira null, como na UI. */
function toColumns(body: FormInput): Row {
  const mapped: Row = {
    title: body.title,
    slug: body.slug,
    subtitle: body.subtitle === undefined ? undefined : body.subtitle || null,
    description: body.description === undefined ? undefined : body.description || null,
    theme_color: body.theme_color,
    background_color: body.background_color,
    button_text: body.button_text,
    confirmation_message: body.confirmation_message,
    redirect_url: body.redirect_url,
    fields: body.fields ? body.fields.map(toStoredField) : undefined,
    layout: body.layout,
    active: body.active,
  }
  return Object.fromEntries(Object.entries(mapped).filter(([, v]) => v !== undefined))
}

// ─── slug ────────────────────────────────────────────────────────────────────

/** Mesma normalização do slugify da UI (Forms.tsx): sem acento, minúsculo, hífen no lugar de símbolos. */
function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
}

function randomSuffix(): string {
  const bytes = new Uint8Array(2)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Slug omitido: gera como a UI (`<slug-da-org>-<título>`) e, se já existir (o slug é
 * ÚNICO NA PLATAFORMA INTEIRA, não por org), tenta de novo com sufixo aleatório.
 */
async function generatedSlugCandidates(ctx: ApiContext, title: string): Promise<string[]> {
  const org = unwrap(
    await ctx.sb.from('organizations').select('slug').eq('id', ctx.orgId).maybeSingle(),
  ) as { slug?: string | null } | null
  const base = [slugify(org?.slug ?? ''), slugify(title)].filter(Boolean).join('-').slice(0, 75).replace(/-+$/, '') || 'formulario'
  const retries = Array.from({ length: SLUG_RETRIES }, () => `${base}-${randomSuffix()}`)
  return [base, ...retries]
}

// ─── handlers de CRUD ────────────────────────────────────────────────────────

async function listForms(ctx: ApiContext): Promise<ApiResult> {
  const page = parsePage(ctx.query)
  const { active } = listQuerySchema.parse({ active: ctx.query.get('active') ?? undefined })

  let query = ctx.sb.from('capture_forms').select(FORM_COLUMNS).eq('org_id', ctx.orgId)
  if (active !== undefined) query = query.eq('active', active)
  query = query.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(page.limit + 1)
  if (page.cursor) query = query.or(keysetOrFilter(page.cursor))

  const rows = unwrap(await query) as PagedRow[]
  const { items, nextCursor } = pageResult(rows, page.limit)
  return list(items.map(publicForm), { nextCursor })
}

async function getForm(ctx: ApiContext): Promise<ApiResult> {
  const id = requireUuid(ctx.params.id, 'ID do formulário')
  return ok(publicForm(await findForm(ctx, id, FORM_COLUMNS)))
}

async function createForm(ctx: ApiContext): Promise<ApiResult> {
  const body = createSchema.parse(await ctx.body())
  if (body.fields) assertFieldRules(body.fields)

  const candidates = body.slug ? [body.slug] : await generatedSlugCandidates(ctx, body.title)
  for (const slug of candidates) {
    // Defaults de colunas omitidas (campos name/email/phone, cores, layout, active=true)
    // vêm do DEFAULT do banco -- os mesmos valores que a UI grava.
    const res = await ctx.sb.from('capture_forms')
      .insert({ ...toColumns(body), slug, org_id: ctx.orgId, created_by: ctx.userId })
      .select(FORM_COLUMNS)
      .single()
    if (!res.error) {
      const form = res.data as Row
      ctx.audit({ action: 'form_created', entityName: String(form.title), metadata: { form_id: form.id } })
      return created(publicForm(form))
    }
    // Só o slug gerado por nós tem nova chance; um slug informado pelo cliente que colide é 409.
    if (res.error.code !== '23505' || body.slug) throw mapFormWriteError(res.error)
  }
  throw errors.conflict('Não foi possível gerar um slug único. Informe um slug.')
}

async function updateForm(ctx: ApiContext): Promise<ApiResult> {
  const id = requireUuid(ctx.params.id, 'ID do formulário')
  const body = updateSchema.parse(await ctx.body())
  if (Object.keys(body).length === 0) throw errors.invalid('Envie ao menos um campo para alterar.')
  if (body.fields) assertFieldRules(body.fields)

  // Sem pré-checagem: o UPDATE filtrado por (id, org_id) que não casa linha devolve null -> 404.
  const res = await ctx.sb.from('capture_forms')
    .update({ ...toColumns(body), updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('org_id', ctx.orgId)
    .select(FORM_COLUMNS)
    .maybeSingle()
  if (res.error) throw mapFormWriteError(res.error)
  if (!res.data) throw errors.notFound('Formulário')

  const form = res.data as Row
  ctx.audit({
    action: 'form_updated',
    entityName: String(form.title),
    metadata: { form_id: id, changed_fields: Object.keys(body) },
  })
  return ok(publicForm(form))
}

/** A UI só mostra a lixeira para owner/admin (`isAdmin`); a API mantém a mesma restrição pro dono do token. */
async function requireOrgAdmin(ctx: ApiContext): Promise<void> {
  const profile = unwrap(
    await ctx.sb.from('profiles').select('role').eq('id', ctx.userId).eq('org_id', ctx.orgId).maybeSingle(),
  ) as { role?: string } | null
  if (profile?.role !== 'owner' && profile?.role !== 'admin') {
    throw errors.forbidden('Somente owner ou admin da organização pode excluir formulários.')
  }
}

async function deleteForm(ctx: ApiContext): Promise<ApiResult> {
  const id = requireUuid(ctx.params.id, 'ID do formulário')
  await requireOrgAdmin(ctx)
  const form = await findForm(ctx, id, 'id,title')

  // Os leads já capturados continuam salvos (só form_events some, por ON DELETE CASCADE).
  unwrap(await ctx.sb.from('capture_forms').delete().eq('id', id).eq('org_id', ctx.orgId))
  ctx.audit({ action: 'form_deleted', entityName: String(form.title), metadata: { form_id: id } })
  return deleted(id)
}

async function listSubmissions(ctx: ApiContext): Promise<ApiResult> {
  assertCanExportLeads(ctx)
  const id = requireUuid(ctx.params.id, 'ID do formulário')
  const page = parsePage(ctx.query)
  await findForm(ctx, id, 'id') // a org dona do formulário é a do token, ou 404

  // Mesmo critério da UI (FormResponsesModal): leads da org com source='form' e
  // source_id 'form_<id>_<dedup>'. O "_" do LIKE é curinga, mas o id é um UUID já
  // verificado como da org e a busca está presa ao org_id: nada de outra org casa.
  let query = ctx.sb.from('leads').select(SUBMISSION_COLUMNS)
    .eq('org_id', ctx.orgId)
    .eq('source', 'form')
    .like('source_id', `form_${id}_%`)
    .is('lgpd_erased_at', null) // lead anonimizado por LGPD é tratado como inexistente (mesmo recorte de GET /leads)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(page.limit + 1)
  if (page.cursor) query = query.or(keysetOrFilter(page.cursor))

  const rows = unwrap(await query) as PagedRow[]
  const { items, nextCursor } = pageResult(rows, page.limit)
  return list(items.map(publicSubmission), { nextCursor })
}

// ─── envio de resposta (reusa submit-capture-form) ───────────────────────────
//
// RATE LIMIT POR IP -- o problema: submit-capture-form limita 20 envios/min por
// IP (`check_rate_limit('form:ip:<ip>')`). Chamada a partir do gateway, TODA
// submissão de TODO cliente da API viria do mesmo IP do servidor e dividiria esse
// único balde (um cliente esgotaria o de todos).
//
// Solução: a função tem um MODO INTERNO -- quem manda um X-Internal-Token válido
// pode informar `x-api-client-key`, que passa a ser a identidade do rate limit
// (balde de 20/min POR TOKEN, isolado entre clientes) e do consent_ip. Sem token
// válido o header é ignorado. Por que não repassar o IP real do integrador:
// provedores de automação (Zapier/Make/n8n cloud) compartilham IP de saída entre
// milhares de clientes. A mesma chamada devolve `lead_id`/`created` (só no modo
// interno). Efeito: `consent_ip` guarda "api-token-<id>" e `consent_user_agent`
// "DizPara-API-v1" -- marca "veio pela API" e liga ao token pela auditoria.
// DEPLOY: submit-capture-form precisa subir ANTES do api-v1.

// Abaixo dos 60 s de workerTimeoutMs do roteador de Edge Functions (o submit pode
// esperar o trigger-processor, que espera o flow-processor: IA, envio de WhatsApp).
const SUBMIT_TIMEOUT_MS = 45_000

interface SubmitOutcome {
  status: number
  data: Row
  /** true = nossa espera acabou; a submit-capture-form segue rodando e conclui sozinha. */
  timedOut?: boolean
  /** true = não dá para saber se a função rodou (conexão caída no meio da chamada). */
  ambiguous?: boolean
}

/** A conexão nem chegou à função (recusada/DNS): repetir é seguro. Qualquer outra falha de rede é AMBÍGUA. */
// Toda falha da FASE DE CONEXÃO do fetch do Deno ("client error (Connect): tcp connect error: ...": recusada, sem rota, rede
// inalcançável, timeout de conexão) e de DNS significa que a requisição NUNCA chegou à função.
const NEVER_REACHED_FUNCTION =
  /client error \(connect\)|tcp connect error|connection refused|econnrefused|os error 11[0135]|dns error|failed to lookup|name resolution|getaddrinfo/i

/**
 * A resposta não prova que a função NÃO rodou: conexão caída no meio ou 200 sem `ok:true` (ela rodou, ou pode estar
 * rodando) e 5xx do Kong/runtime (a função sempre responde `{error: string}` quando ela mesma falha). Devolver 5xx nos
 * dois primeiros liberaria a Idempotency-Key e o retry reexecutaria `form_submitted` (automação, notificação e webhook
 * disparam de novo): vira 202, como o timeout. O 5xx de Kong/runtime é decidido pelo ledger (`functionRecordedSubmit`).
 */
function isAmbiguousOutcome(outcome: SubmitOutcome): boolean {
  if (outcome.ambiguous === true) return true
  if (isGatewayFailure(outcome)) return true
  return outcome.status === 200 && outcome.data.ok !== true
}

/** 5xx que NÃO veio da submit-capture-form (ela responde `{error: string}` quando falha): Kong/runtime, ex.: "worker boot error". */
function isGatewayFailure(outcome: SubmitOutcome): boolean {
  return outcome.status >= 500 && typeof outcome.data.error !== 'string'
}

/**
 * A submit-capture-form grava `form_events` (submit, com o session_id desta requisição) DEPOIS do lead e das automações, também
 * para lead deduplicado: com a linha, a função rodou até o fim. Sem ela, num 5xx de Kong/runtime, ela não rodou -- repetir é
 * seguro. Na dúvida (ledger ilegível) assume que rodou: errar para esse lado custa um 202; o outro custaria automação em dobro.
 */
async function functionRecordedSubmit(ctx: ApiContext, formId: string, sessionId: string): Promise<boolean> {
  const { data, error } = await ctx.sb.from('form_events').select('id')
    .eq('org_id', ctx.orgId).eq('form_id', formId).eq('event_type', 'submit').eq('session_id', sessionId).limit(1)
  if (error) {
    console.error('[api-v1] POST /forms/:slug/submissions: ledger form_events ilegível:', error.message)
    return true
  }
  return Array.isArray(data) && data.length > 0
}

const PROCESSING_MESSAGE =
  'Não foi possível confirmar o resultado dentro desta chamada (demora ou falha de comunicação): a resposta pode já ter sido registrada ou continuar sendo processada em segundo plano. ' +
  'Não repita o envio: repetir dispara de novo as automações, notificações e webhooks deste formulário. ' +
  'Confira o lead em GET /forms/{id}/submissions em alguns minutos.'

function parseAnswers(raw: Row): Record<string, string> {
  const issues: Issue[] = []
  const entries = Object.entries(raw)
  if (entries.length === 0) issues.push({ field: 'fields', message: 'informe ao menos um campo.' })
  if (entries.length > MAX_FORM_FIELDS) {
    issues.push({ field: 'fields', message: `no máximo ${MAX_FORM_FIELDS} campos por resposta.` })
  }
  const valid: Array<[string, string]> = []
  for (const [key, value] of entries) {
    const path = `fields.${key.slice(0, 50)}`
    if (!FIELD_KEY_RE.test(key)) issues.push({ field: path, message: 'chave inválida (use só letras, números, "_" e "-").' })
    else if (typeof value !== 'string') issues.push({ field: path, message: 'deve ser um texto (ex.: avaliação "5"; múltipla escolha "a|b").' })
    else if (value.length > ANSWER_VALUE_MAX) issues.push({ field: path, message: `deve ter no máximo ${ANSWER_VALUE_MAX} caracteres.` })
    else if (CONTROL_CHARS.test(value)) issues.push({ field: path, message: 'contém caracteres de controle inválidos.' })
    else valid.push([key, value])
  }
  if (issues.length > 0) throw errors.invalid('Um ou mais campos são inválidos.', issues)
  return Object.fromEntries(valid)
}

async function callCaptureFunction(ctx: ApiContext, payload: Row): Promise<SubmitOutcome> {
  const base = Deno.env.get('SUPABASE_URL') ?? ''
  if (!base) throw errors.upstream()
  // Chave anônima: é exatamente o que o navegador do visitante manda (menor privilégio).
  const bearer = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  const internalToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
  const clientKey = `api-token-${ctx.tokenId}`
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'DizPara-API-v1',
    'x-api-client-key': clientKey,
    ...(bearer ? { Authorization: `Bearer ${bearer}`, apikey: bearer } : {}),
    ...(internalToken ? { 'x-internal-token': internalToken } : {}),
  }
  try {
    const res = await fetch(`${base}/functions/v1/submit-capture-form`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS),
    })
    const data: unknown = await res.json().catch(() => ({}))
    return { status: res.status, data: isRecord(data) ? data : {} }
  } catch (e) {
    if (e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      return { status: 0, data: {}, timedOut: true }
    }
    const reason = e instanceof Error ? e.message : String(e)
    console.error('[api-v1] falha ao chamar submit-capture-form:', reason)
    if (NEVER_REACHED_FUNCTION.test(reason)) throw errors.upstream()
    return { status: 0, data: {}, ambiguous: true }
  }
}

/** submit-capture-form devolve 503 quando o lead não foi salvo; se a causa é a base cheia (migration 296), é 402. */
async function capacityOrUpstream(ctx: ApiContext): Promise<ApiError> {
  const org = unwrap(
    await ctx.sb.from('organizations').select('leads_storage_cap,leads_stored').eq('id', ctx.orgId).maybeSingle(),
  ) as { leads_storage_cap: number | null; leads_stored: number | null } | null
  if (org && org.leads_storage_cap !== null && (org.leads_stored ?? 0) >= org.leads_storage_cap) {
    return errors.planLimit(
      'A base de leads do seu plano está no limite: a resposta não foi salva. Libere espaço ou faça upgrade.',
      { limit: 'leads_storage' },
    )
  }
  return errors.upstream('Não foi possível registrar a resposta agora. Tente novamente em alguns minutos.')
}

/** Traduz a resposta de erro da Edge Function. As mensagens 400 são nossas (escritas em submit-capture-form), seguras de repassar. */
async function mapSubmitFailure(ctx: ApiContext, outcome: SubmitOutcome): Promise<ApiError> {
  const { status, data } = outcome
  const message = typeof data.error === 'string' ? data.error.slice(0, 300) : ''
  if (status === 400) return errors.invalid(message || 'Resposta inválida para este formulário.')
  if (status === 403 && message === 'Formulário inativo') {
    return errors.unprocessable('O formulário está inativo e não aceita respostas.')
  }
  if (status === 404) return errors.notFound('Formulário')
  if (status === 413) return new ApiError(413, 'payload_too_large', 'A resposta é maior que o limite aceito.')
  if (status === 429) {
    return new ApiError(
      429,
      'rate_limited',
      'Respostas demais em pouco tempo para este token ou formulário. Aguarde um minuto.',
      { headers: { 'Retry-After': '60' } },
    )
  }
  if (status === 503) return await capacityOrUpstream(ctx)
  console.error('[api-v1] submit-capture-form respondeu', status)
  return errors.upstream()
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

async function submitAnswer(ctx: ApiContext): Promise<ApiResult> {
  const slug = ctx.params.slug
  if (!SLUG_RE.test(slug)) throw errors.invalid('Slug do formulário inválido.')
  const body = submissionSchema.parse(await ctx.body())
  const answers = parseAnswers(body.fields)
  // A UI bloqueia o envio sem o aceite do aviso de privacidade (LGPD, Art. 8º §1º):
  // quem envia pela API atesta que o titular marcou o mesmo aceite.
  if (body.consent_given !== true) {
    throw errors.invalid('consent_given deve ser true: o titular precisa ter aceito o aviso de privacidade, como no formulário público.')
  }

  // Isolação: o slug é global, então a busca é presa à org do token. Slug de outra org = 404.
  const form = unwrap(
    await ctx.sb.from('capture_forms').select('id,title,active').eq('slug', slug).eq('org_id', ctx.orgId).maybeSingle(),
  ) as { id: string; title: string; active: boolean } | null
  if (!form) throw errors.notFound('Formulário')
  if (!form.active) throw errors.unprocessable('O formulário está inativo e não aceita respostas.')

  const sessionId = `api-${ctx.requestId}`
  const outcome = await callCaptureFunction(ctx, {
    slug,
    fields: answers,
    consent_given: true,
    // Sem session_id o `form_events.submit` nascia com session NULL e o modal de respostas do app
    // (que conta "Envios" por sessão distinta) ignorava os envios pela API: o lead aparecia na lista,
    // mas o número de envios e a conversão não. Um id por requisição (a função corta em 100 caracteres).
    session_id: sessionId,
    ...(body.consent_notice_version ? { consent_notice_version: body.consent_notice_version } : {}),
  })
  if (outcome.timedOut || isAmbiguousOutcome(outcome)) {
    // 5xx de Kong/runtime ("worker boot error"): se o ledger não tem o envio desta requisição, a função NÃO rodou e nada foi
    // salvo -- 202 gravaria a Idempotency-Key e a resposta se perderia em silêncio; erro comum deixa o integrador repetir.
    if (!outcome.timedOut && isGatewayFailure(outcome) && !(await functionRecordedSubmit(ctx, form.id, sessionId))) {
      throw await mapSubmitFailure(ctx, outcome)
    }
    // 202 (e NÃO erro) é deliberado: o gateway libera a Idempotency-Key em erro, e o
    // retry reexecutaria `form_submitted` (a dedup reaproveita o lead, mas a
    // automação, a notificação e o webhook disparam sempre). Com 202 gravado, o
    // replay devolve esta resposta sem executar nada. Vale para o timeout e para a
    // resposta AMBÍGUA (conexão caída, 5xx sem {error}, 200 sem ok): a função pode ter rodado.
    ctx.audit({
      action: 'form_submitted',
      entityName: form.title,
      metadata: { form_id: form.id, ...(outcome.timedOut ? { timed_out: true } : { ambiguous: true }) },
    })
    return accepted({
      submitted: false,
      status: 'processing',
      form_id: form.id,
      lead_id: null,
      created: null,
      message: PROCESSING_MESSAGE,
    })
  }
  if (outcome.status !== 200 || outcome.data.ok !== true) throw await mapSubmitFailure(ctx, outcome)

  // No modo interno a função devolve lead_id/created.
  const rawLeadId = stringOrNull(outcome.data.lead_id)
  const leadId = rawLeadId && isUuid(rawLeadId) ? rawLeadId : null
  const leadCreated = typeof outcome.data.created === 'boolean' ? outcome.data.created : null

  ctx.audit({
    action: 'form_submitted',
    entityName: form.title,
    metadata: { form_id: form.id, ...(leadId ? { lead_id: leadId } : {}) },
  })
  return created({
    submitted: true,
    form_id: form.id,
    lead_id: leadId,
    created: leadCreated,
    confirmation_message: stringOrNull(outcome.data.confirmation_message),
    redirect_url: stringOrNull(outcome.data.redirect_url),
  })
}

// ─── rotas ───────────────────────────────────────────────────────────────────

export const formRoutes: RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/forms',
    scope: 'forms:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Lista os formulários de captura da organização (filtro opcional active)',
    handler: listForms,
  }),

  defineRoute({
    method: 'GET',
    path: '/forms/:id',
    scope: 'forms:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Detalhe de um formulário, com campos e contador de envios',
    handler: getForm,
  }),

  defineRoute({
    method: 'POST',
    path: '/forms',
    scope: 'forms:write',
    rateClass: 'write',
    idempotency: 'optional',
    summary: 'Cria um formulário de captura (respeita o limite de formulários do plano)',
    handler: createForm,
  }),

  defineRoute({
    method: 'PATCH',
    path: '/forms/:id',
    scope: 'forms:write',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Altera um formulário (título, slug, campos, aparência, ativo)',
    handler: updateForm,
  }),

  defineRoute({
    method: 'DELETE',
    path: '/forms/:id',
    scope: 'forms:write',
    rateClass: 'write',
    idempotency: 'none',
    summary: 'Exclui um formulário (owner/admin); os leads já capturados são mantidos',
    handler: deleteForm,
  }),

  defineRoute({
    method: 'GET',
    path: '/forms/:id/submissions',
    scope: 'forms:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Respostas recebidas por um formulário (os leads gerados), mais recentes primeiro. Exige que o dono do token possa exportar leads',
    handler: listSubmissions,
  }),

  defineRoute({
    method: 'POST',
    path: '/forms/:slug/submissions',
    scope: 'forms:submit',
    rateClass: 'write',
    idempotency: 'optional',
    summary: 'Envia uma resposta ao formulário como se fosse o visitante (pelo mesmo caminho do formulário público)',
    handler: submitAnswer,
  }),
]
