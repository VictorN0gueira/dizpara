// Validação compartilhada de condition/payload das automações clássicas (tabela
// `triggers`) -- a Edge Function `trigger-processor` continua sendo o único lugar
// que EXECUTA um trigger; este arquivo só valida a FORMA do que entra pela API
// pública antes de ir pro banco (sem acesso a banco, 100% funções puras).
//
// Toda forma exata (nome de campo, tipo, lista de valores aceitos) vem de
// `.superpowers/sdd/2026-10-23-api-automations-classic-plan/task-0-findings.md`
// (§1 schema, §2 actions[] + dual-write legado, §3 condition por event_type, §4
// payload por action_type) -- re-confirmado ao vivo contra o banco e o código-fonte
// da UI (`src/features/automations/Automations.tsx`). Nenhum valor foi inventado
// aqui; onde a UI tem uma forma, este arquivo espelha ela byte a byte.
//
// Este arquivo NUNCA importa de `src/` (é Deno/Edge Function, `src/` é só
// front-end empacotado pelo Vite) -- os tipos `TriggerEventType`/`TriggerActionType`/
// `TriggerAction`/`TemplateBindings` abaixo são redeclarações locais que espelham,
// respectivamente, `src/shared/types/database.ts` e
// `src/shared/lib/whatsappTemplate/bindings.ts` (mesmo padrão já usado por
// `_shared/whatsapp/message-mode.ts` e `_shared/whatsapp/template-bindings.ts` --
// cópias Deno "irmãs" de arquivos `src/` que precisam ser atualizadas manualmente
// se a forma mudar do lado do front-end; CLAUDE.md documenta esse padrão de
// sincronização manual e seus riscos conhecidos).

import { errors } from '../types.ts'
import { s } from '../validate.ts'

// ─── Enums confirmados pelos CHECK constraints vivos (findings §1) ──────────

export const TRIGGER_EVENT_TYPES = [
  'lead_created', 'lead_status_changed', 'scheduled', 'form_submitted', 'tag_added', 'message_received',
] as const
export type TriggerEventType = (typeof TRIGGER_EVENT_TYPES)[number]

export const TRIGGER_ACTION_TYPES = [
  'send_whatsapp', 'send_email', 'add_tag', 'change_status', 'remove_tag',
  'add_note', 'send_webhook', 'assign_to_group', 'update_score', 'ai_qualify_lead',
] as const
export type TriggerActionType = (typeof TRIGGER_ACTION_TYPES)[number]

/** Teto de ações por automação aceito pela API/MCP (a tela não limita). Ver `validateTriggerActions`. */
export const MAX_TRIGGER_ACTIONS = 20

export type ConditionJson = Record<string, unknown>
export type PayloadJson = Record<string, unknown>

/** `triggers.actions` (jsonb array) -- 1 trigger tem N ações (findings §2). */
export interface TriggerAction {
  action_type: TriggerActionType
  action_payload: Record<string, unknown>
}

// ─── isActionAllowedForEvent ─────────────────────────────────────────────────

// Espelha `ACTION_CONFIG.onlyEvents` em `src/features/automations/Automations.tsx:74-92`
// -- hoje só UMA entrada tem restrição (findings §4, subseção "ACTION_CONFIG.onlyEvents").
// Sincronização MANUAL: se a UI ganhar uma 2ª ação restrita a eventos específicos,
// este mapa precisa ser atualizado junto (não há import possível, é um .tsx com
// ícones/React).
const ONLY_EVENTS: Partial<Record<TriggerActionType, readonly TriggerEventType[]>> = {
  ai_qualify_lead: ['message_received'],
}

export function isActionAllowedForEvent(eventType: TriggerEventType, actionType: TriggerActionType): boolean {
  const onlyEvents = ONLY_EVENTS[actionType]
  if (!onlyEvents) return true
  return onlyEvents.includes(eventType)
}

// ─── building blocks reaproveitados pelas formas de condition/payload ───────

// Mesmo teto de `MAX_TAG_NAME_LENGTH` em `routes/tags.ts:45` -- não importado de lá
// de propósito (convenção do projeto: módulo de validação autocontido, ver
// comentário equivalente em `smart-lists.ts` sobre `HEX_COLOR_RE`).
const MAX_TAG_LENGTH = 50

// instance_id / group_id / form_id / email_config_id / whatsapp_template_id: DECISÃO
// da Task 0 (findings §4) -- validar só PRESENÇA + string não-vazia, nunca formato
// UUID nem existência/propriedade no banco (isso é um acesso a banco, fora do
// escopo de um validador puro; fica pra Task 4/5). O teto de tamanho aqui é só
// uma rede de segurança contra payload absurdamente grande, não uma regra de
// negócio confirmada na Task 0.
const MAX_FREEFORM_ID_LENGTH = 200

const STATUS_OPTIONS = ['novo', 'em_contato', 'qualificado', 'descartado', 'vendido'] as const
type StatusOption = (typeof STATUS_OPTIONS)[number]

// from_status/to_status aceitam '' (= "qualquer") ALÉM de um STATUS_OPTIONS (findings §3).
const STATUS_OR_EMPTY = ['', ...STATUS_OPTIONS] as const

// tag_contains: campo global que TODO event_type aceita, EXCETO tag_added
// (findings §3 -- confirmado pelo guard `eventType !== 'tag_added'` na UI).
const tagContainsField = s.string({ max: MAX_TAG_LENGTH }).optional()

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// ─── validateTriggerCondition — uma forma por event_type (findings §3) ──────

const leadCreatedConditionSchema = s.object({
  // STRING 'true'|'false', nunca booleano -- a UI lê com `(conditions.skip_bulk_import ?? 'true') !== 'false'`,
  // então um boolean bruto quebraria essa comparação silenciosamente se fosse aceito.
  skip_bulk_import: s.enum(['true', 'false'] as const).optional(),
  tag_contains: tagContainsField,
})

const leadStatusChangedConditionSchema = s.object({
  from_status: s.enum(STATUS_OR_EMPTY).optional(),
  to_status: s.enum(STATUS_OR_EMPTY).optional(),
  tag_contains: tagContainsField,
})

const scheduledConditionSchema = s.object({
  run_at: s.datetime(),
  repeat: s.enum(['once', 'daily', 'weekly'] as const).optional(),
  tag_contains: tagContainsField,
  // Chaves BACKEND-OWNED: o cron do trigger-processor as grava em `conditions` depois
  // do 1º disparo (nunca escritas pelo cliente/UI). Precisam ser aceitas aqui pra um
  // PATCH que leia o trigger via GET e ecoe `conditions` de volta (ex.: só mudando
  // `name`) não ser rejeitado por "campo desconhecido" -- Ruling R10, findings §3.
  last_fired: s.datetime().optional(),
  scheduled_failed_lead_ids: s.array(s.uuid(), { max: 100 }).optional(),
})

const formSubmittedConditionSchema = s.object({
  // '' /ausente = "qualquer formulário" (findings §3) -- sem checagem de existência
  // de `capture_forms` aqui (formulário pode ter sido excluído depois).
  form_id: s.string({ max: MAX_FREEFORM_ID_LENGTH }).optional(),
  tag_contains: tagContainsField,
})

const tagAddedConditionSchema = s.object({
  // '' /ausente = "qualquer tag" (findings §3). Tag é freeform (sem enum -- tags são
  // por org). Este é o ÚNICO event_type que NÃO recebe `tag_contains` (confirmado
  // pelo guard `eventType !== 'tag_added'` na UI).
  tag: s.string({ max: MAX_TAG_LENGTH }).optional(),
})

const messageReceivedConditionSchema = s.object({
  // Confirmado (findings §3): não existe bloco de condição específico pra este
  // evento na UI -- só o filtro global `tag_contains`.
  tag_contains: tagContainsField,
})

export function validateTriggerCondition(eventType: TriggerEventType, conditionsJson: unknown): ConditionJson {
  switch (eventType) {
    case 'lead_created':
      return leadCreatedConditionSchema.parse(conditionsJson) as ConditionJson
    case 'lead_status_changed':
      return leadStatusChangedConditionSchema.parse(conditionsJson) as ConditionJson
    case 'scheduled':
      return scheduledConditionSchema.parse(conditionsJson) as ConditionJson
    case 'form_submitted':
      return formSubmittedConditionSchema.parse(conditionsJson) as ConditionJson
    case 'tag_added':
      return tagAddedConditionSchema.parse(conditionsJson) as ConditionJson
    case 'message_received':
      return messageReceivedConditionSchema.parse(conditionsJson) as ConditionJson
  }
  // Exaustivo -- TriggerEventType cobre os 6 valores do CHECK constraint
  // (findings §1); só alcançado se um chamador fizer `as TriggerEventType` de
  // uma string fora da lista (nunca confiar no tipo estático sozinho aqui).
  throw errors.invalid(`event_type desconhecido: ${String(eventType)}.`, { field: 'event_type' })
}

// ─── TemplateBindings — checagem ESTRUTURAL (findings §4) ───────────────────
//
// Redeclaração local de `src/shared/lib/whatsappTemplate/bindings.ts` (mirror Deno
// já existente em `_shared/whatsapp/template-bindings.ts`, confirmado
// byte-idêntico na Task 0). Só a FORMA é validada aqui -- `s.*` não tem união
// discriminada nativa, então isto é um checker estrutural artesanal, no mesmo
// espírito de `parseRule` em `routes/smart-lists.ts:144-154`. Validar se os
// bindings realmente preenchem os slots de UM template específico (contra o
// `components` parseado) é tarefa de `validateBindings` (Task 4/5, precisa de
// leitura no banco) -- nunca duplicado aqui.

type BindingSource = 'lead' | 'fixed' | 'template_default' | 'storage'

interface LeadBinding { src: 'lead'; field: 'nome' | 'email' | 'telefone' | 'cidade' | 'empresa'; fallback?: string }
interface FixedBinding { src: 'fixed'; value: string }
interface TemplateDefaultMediaBinding { src: 'template_default' }
interface StorageMediaBinding { src: 'storage'; path: string; mime: string }

type BodyBinding = LeadBinding | FixedBinding
type MediaBinding = TemplateDefaultMediaBinding | StorageMediaBinding | LeadBinding | FixedBinding

interface ButtonBinding {
  type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER' | 'COPY_CODE'
  intent?: string
  suffix?: BodyBinding
  coupon?: BodyBinding
}

interface CardBindings {
  header?: MediaBinding
  body?: Record<string, BodyBinding>
  buttons?: Record<string, ButtonBinding>
}

interface TemplateBindings {
  v: 1
  body?: Record<string, BodyBinding>
  header?: { text?: BodyBinding; media?: MediaBinding }
  buttons?: Record<string, ButtonBinding>
  cards?: CardBindings[]
}

const LEAD_BINDING_FIELDS = ['nome', 'email', 'telefone', 'cidade', 'empresa'] as const
const BUTTON_BINDING_TYPES = ['QUICK_REPLY', 'URL', 'PHONE_NUMBER', 'COPY_CODE'] as const
const MEDIA_BINDING_SOURCES: readonly BindingSource[] = ['lead', 'fixed', 'template_default', 'storage']

function parseBodyBinding(raw: unknown, path: string): BodyBinding {
  if (!isPlainObject(raw)) throw errors.invalid(`${path} deve ser um objeto.`, { field: path })
  if (raw.src === 'lead') {
    if (typeof raw.field !== 'string' || !(LEAD_BINDING_FIELDS as readonly string[]).includes(raw.field)) {
      throw errors.invalid(`${path}.field deve ser um de: ${LEAD_BINDING_FIELDS.join(', ')}.`, { field: `${path}.field` })
    }
    if (raw.fallback !== undefined && typeof raw.fallback !== 'string') {
      throw errors.invalid(`${path}.fallback deve ser um texto.`, { field: `${path}.fallback` })
    }
    const out: LeadBinding = { src: 'lead', field: raw.field as LeadBinding['field'] }
    if (typeof raw.fallback === 'string') out.fallback = raw.fallback
    return out
  }
  if (raw.src === 'fixed') {
    if (typeof raw.value !== 'string') throw errors.invalid(`${path}.value deve ser um texto.`, { field: `${path}.value` })
    return { src: 'fixed', value: raw.value }
  }
  throw errors.invalid(`${path}.src deve ser "lead" ou "fixed".`, { field: `${path}.src` })
}

function parseMediaBinding(raw: unknown, path: string): MediaBinding {
  if (!isPlainObject(raw)) throw errors.invalid(`${path} deve ser um objeto.`, { field: path })
  if (raw.src === 'template_default') return { src: 'template_default' }
  if (raw.src === 'storage') {
    if (typeof raw.path !== 'string' || raw.path.length === 0) throw errors.invalid(`${path}.path deve ser um texto não vazio.`, { field: `${path}.path` })
    if (typeof raw.mime !== 'string' || raw.mime.length === 0) throw errors.invalid(`${path}.mime deve ser um texto não vazio.`, { field: `${path}.mime` })
    return { src: 'storage', path: raw.path, mime: raw.mime }
  }
  if (raw.src === 'lead' || raw.src === 'fixed') return parseBodyBinding(raw, path)
  throw errors.invalid(`${path}.src deve ser um de: ${MEDIA_BINDING_SOURCES.join(', ')}.`, { field: `${path}.src` })
}

function parseButtonBinding(raw: unknown, path: string): ButtonBinding {
  if (!isPlainObject(raw)) throw errors.invalid(`${path} deve ser um objeto.`, { field: path })
  if (typeof raw.type !== 'string' || !(BUTTON_BINDING_TYPES as readonly string[]).includes(raw.type)) {
    throw errors.invalid(`${path}.type deve ser um de: ${BUTTON_BINDING_TYPES.join(', ')}.`, { field: `${path}.type` })
  }
  const out: ButtonBinding = { type: raw.type as ButtonBinding['type'] }
  if (raw.intent !== undefined) {
    if (typeof raw.intent !== 'string') throw errors.invalid(`${path}.intent deve ser um texto.`, { field: `${path}.intent` })
    out.intent = raw.intent
  }
  if (raw.suffix !== undefined) out.suffix = parseBodyBinding(raw.suffix, `${path}.suffix`)
  if (raw.coupon !== undefined) out.coupon = parseBodyBinding(raw.coupon, `${path}.coupon`)
  return out
}

function parseBodyBindingsMap(raw: unknown, path: string): Record<string, BodyBinding> {
  if (!isPlainObject(raw)) throw errors.invalid(`${path} deve ser um objeto.`, { field: path })
  const out: Record<string, BodyBinding> = {}
  for (const key of Object.keys(raw)) out[key] = parseBodyBinding(raw[key], `${path}.${key}`)
  return out
}

function parseButtonBindingsMap(raw: unknown, path: string): Record<string, ButtonBinding> {
  if (!isPlainObject(raw)) throw errors.invalid(`${path} deve ser um objeto.`, { field: path })
  const out: Record<string, ButtonBinding> = {}
  for (const key of Object.keys(raw)) out[key] = parseButtonBinding(raw[key], `${path}.${key}`)
  return out
}

function parseCardBindings(raw: unknown, path: string): CardBindings {
  if (!isPlainObject(raw)) throw errors.invalid(`${path} deve ser um objeto.`, { field: path })
  const out: CardBindings = {}
  if (raw.header !== undefined) out.header = parseMediaBinding(raw.header, `${path}.header`)
  if (raw.body !== undefined) out.body = parseBodyBindingsMap(raw.body, `${path}.body`)
  if (raw.buttons !== undefined) out.buttons = parseButtonBindingsMap(raw.buttons, `${path}.buttons`)
  return out
}

/** Valida só a FORMA estrutural de `template_bindings` -- ver cabeçalho da seção. */
function parseTemplateBindings(raw: unknown): TemplateBindings {
  if (!isPlainObject(raw)) throw errors.invalid('template_bindings deve ser um objeto.', { field: 'template_bindings' })
  if (raw.v !== 1) throw errors.invalid('template_bindings.v deve ser 1.', { field: 'template_bindings.v' })
  const out: TemplateBindings = { v: 1 }
  if (raw.body !== undefined) out.body = parseBodyBindingsMap(raw.body, 'template_bindings.body')
  if (raw.header !== undefined) {
    if (!isPlainObject(raw.header)) throw errors.invalid('template_bindings.header deve ser um objeto.', { field: 'template_bindings.header' })
    const header: { text?: BodyBinding; media?: MediaBinding } = {}
    if (raw.header.text !== undefined) header.text = parseBodyBinding(raw.header.text, 'template_bindings.header.text')
    if (raw.header.media !== undefined) header.media = parseMediaBinding(raw.header.media, 'template_bindings.header.media')
    out.header = header
  }
  if (raw.buttons !== undefined) out.buttons = parseButtonBindingsMap(raw.buttons, 'template_bindings.buttons')
  if (raw.cards !== undefined) {
    if (!Array.isArray(raw.cards)) throw errors.invalid('template_bindings.cards deve ser uma lista.', { field: 'template_bindings.cards' })
    out.cards = raw.cards.map((card, idx) => parseCardBindings(card, `template_bindings.cards[${idx}]`))
  }
  return out
}

// ─── validateTriggerPayload — uma forma por action_type (findings §4) ───────

// 'template'|'free'|'combined' -- mesmo union de `_shared/whatsapp/message-mode.ts`
// (MessageMode), redeclarado aqui pra não criar uma dependência cruzada entre
// módulos de validação só por causa de 1 union de 3 strings.
const WHATSAPP_MESSAGE_MODES = ['template', 'free', 'combined'] as const

const sendWhatsAppBaseSchema = s.object({
  // Sempre obrigatório (presença só, ver MAX_FREEFORM_ID_LENGTH acima) -- a UI exige
  // mesmo em modo "template" (findings §4, passo 1 da validação de save).
  instance_id: s.string({ min: 1, max: MAX_FREEFORM_ID_LENGTH }),
  message: s.string({ max: 4096 }).optional(),
  target: s.enum(['lead', 'group'] as const).optional(),
  group_jid: s.string({ min: 1, max: MAX_FREEFORM_ID_LENGTH }).optional(),
  // Cache de exibição (nome do grupo escolhido) -- nunca obrigatório, nunca
  // cruzado com `group_jid` (findings §4: "never validated, never required").
  group_name: s.string({ max: 200 }).optional(),
  media_url: s.string({ max: 2048 }).optional(),
  media_type: s.string({ max: 100 }).optional(),
  // STRING 'true'|'false', mesma convenção de `skip_bulk_import`.
  mention_all: s.enum(['true', 'false'] as const).optional(),
  whatsapp_template_id: s.string({ min: 1, max: MAX_FREEFORM_ID_LENGTH }).optional(),
  message_mode: s.enum(WHATSAPP_MESSAGE_MODES).nullable().optional(),
  // Validado em forma genérica aqui (objeto, sem NUL/chave de protótipo); a
  // checagem ESTRUTURAL de verdade (parseTemplateBindings) roda depois, só se o
  // valor não for nulo/ausente -- ver validateSendWhatsAppPayload.
  template_bindings: s.json().nullable().optional(),
})

/**
 * `send_whatsapp` precisa de validação condicional que `s.object` sozinho não
 * expressa (campo obrigatório DEPENDE do valor de outro campo) -- replica a ordem
 * exata de `Automations.tsx:370-407` (findings §4):
 *   1. instance_id sempre obrigatório (já no schema base).
 *   2. message_mode === 'template' (IGUALDADE ESTRITA, não o resolver
 *      `resolveMessageMode`) exige whatsapp_template_id; caso contrário
 *      (ausente/'free'/'combined') exige message não-vazia.
 *   3. target === 'group' exige group_jid.
 */
function validateSendWhatsAppPayload(raw: unknown): PayloadJson {
  const base = sendWhatsAppBaseSchema.parse(raw)
  const out: Record<string, unknown> = { ...base }

  if (base.message_mode === 'template') {
    if (!base.whatsapp_template_id) {
      throw errors.invalid('whatsapp_template_id é obrigatório quando message_mode é "template".', { field: 'whatsapp_template_id' })
    }
  } else if (!base.message || base.message.trim().length === 0) {
    throw errors.invalid('message é obrigatório quando a mensagem não usa um template (message_mode ausente, "free" ou "combined").', { field: 'message' })
  }

  if (base.target === 'group' && !base.group_jid) {
    throw errors.invalid('group_jid é obrigatório quando target é "group".', { field: 'group_jid' })
  }

  if (base.template_bindings !== undefined && base.template_bindings !== null) {
    out.template_bindings = parseTemplateBindings(base.template_bindings)
  }

  return out as PayloadJson
}

const sendEmailPayloadSchema = s.object({
  email_config_id: s.string({ min: 1, max: MAX_FREEFORM_ID_LENGTH }),
  subject: s.string({ min: 1, max: 200 }),
  message: s.string({ min: 1, max: 20_000 }),
})

const tagPayloadSchema = s.object({
  tag: s.string({ min: 1, max: MAX_TAG_LENGTH }),
})

const addNotePayloadSchema = s.object({
  note: s.string({ min: 1, max: 4096 }),
})

// A UI não restringe a host público pra este campo (findings §4), e este validador é PURO (sem rede), então a
// forma aceita aqui é só "URL http(s) válida". A API é mais estrita que a tela de propósito: o destino público, o
// teto de hosts distintos e a exigência de `leads:read` + permissão de exportar são conferidos na ROTA, em
// `assertWebhookActionsAllowed` (routes/automations.ts), porque dependem de DNS e do contexto do token.
const sendWebhookPayloadSchema = s.object({
  url: s.url(),
})

const assignToGroupPayloadSchema = s.object({
  group_id: s.string({ min: 1, max: MAX_FREEFORM_ID_LENGTH }),
})

const SCORE_OPERATIONS = ['set', 'increment', 'decrement'] as const

const updateScoreBaseSchema = s.object({
  operation: s.enum(SCORE_OPERATIONS),
  // O valor cru é SEMPRE string (lido de um <input type="text"> na UI, nunca um
  // número JSON) -- findings §4.
  value: s.string({ min: 1, max: 10 }),
})

/**
 * Replica EXATAMENTE `Automations.tsx`: `parseInt(p.value ?? '', 10)` seguido de
 * `isNaN(v) || v < 0 || v > 100` -- inclusive a leniência do `parseInt` (ex.:
 * "50abc" vira 50 e passa), porque é isso que a UI faz hoje (findings §4: "mirror
 * the UI's strict-equality save-time check", mesmo princípio aplicado aqui).
 */
function validateUpdateScorePayload(raw: unknown): PayloadJson {
  const base = updateScoreBaseSchema.parse(raw)
  const n = Number.parseInt(base.value, 10)
  if (Number.isNaN(n) || n < 0 || n > 100) {
    throw errors.invalid('value deve ser um texto representando um número inteiro entre 0 e 100.', { field: 'value' })
  }
  return base as PayloadJson
}

const changeStatusPayloadSchema = s.object({
  // Sem default implícito (a UI tem um useEffect de wizard que preenche
  // 'em_contato' na hora de escolher a ação -- a API não tem esse passo, então
  // `status` é SEMPRE obrigatório aqui, fail-closed; Ruling R6, findings §4).
  status: s.enum(STATUS_OPTIONS),
})

// `{}` -- nenhum campo. `s.object({})` já rejeita qualquer chave por construção
// (fail-closed), que é a recomendação da Task 0 pra esta ação (findings §4,
// Ruling R5).
const aiQualifyLeadPayloadSchema = s.object({})

export function validateTriggerPayload(actionType: TriggerActionType, payloadJson: unknown): PayloadJson {
  switch (actionType) {
    case 'send_whatsapp':
      return validateSendWhatsAppPayload(payloadJson)
    case 'send_email':
      return sendEmailPayloadSchema.parse(payloadJson) as PayloadJson
    case 'add_tag':
    case 'remove_tag':
      return tagPayloadSchema.parse(payloadJson) as PayloadJson
    case 'add_note':
      return addNotePayloadSchema.parse(payloadJson) as PayloadJson
    case 'send_webhook':
      return sendWebhookPayloadSchema.parse(payloadJson) as PayloadJson
    case 'assign_to_group':
      return assignToGroupPayloadSchema.parse(payloadJson) as PayloadJson
    case 'update_score':
      return validateUpdateScorePayload(payloadJson)
    case 'change_status':
      return changeStatusPayloadSchema.parse(payloadJson) as PayloadJson
    case 'ai_qualify_lead':
      return aiQualifyLeadPayloadSchema.parse(payloadJson) as PayloadJson
  }
  // Exaustivo -- TriggerActionType cobre os 10 valores do CHECK constraint
  // (findings §1); mesma rede de segurança de validateTriggerCondition acima.
  throw errors.invalid(`action_type desconhecido: ${String(actionType)}.`, { field: 'action_type' })
}

// ─── validateTriggerActions ──────────────────────────────────────────────────

/**
 * `triggers.actions` é um array JSONB com N ações (findings §2) -- a UI rejeita
 * salvar com `selectedActions.length === 0` (`Automations.tsx:354`), então esta
 * função replica o mesmo piso aqui. Cada item precisa ter EXATAMENTE a forma
 * `{ action_type, action_payload }` (chave desconhecida é rejeitada, mesma
 * filosofia whitelist de `s.object`), `action_type` tem que ser permitido pro
 * `eventType` (isActionAllowedForEvent) e `action_payload` passa pela mesma
 * validação de `validateTriggerPayload`. Qualquer item inválido derruba o
 * array INTEIRO -- nunca um sucesso parcial que gravaria uma ação só.
 */
export function validateTriggerActions(eventType: TriggerEventType, actionsJson: unknown): TriggerAction[] {
  if (!Array.isArray(actionsJson)) {
    throw errors.invalid('actions deve ser uma lista.', { field: 'actions' })
  }
  if (actionsJson.length < 1) {
    throw errors.invalid('actions deve conter ao menos uma ação.', { field: 'actions' })
  }
  // O trigger-processor executa as ações EM SEQUÊNCIA a cada evento. Sem teto, o corpo de 1 MiB comportava ~11 mil
  // ações (por exemplo, milhares de POSTs para o mesmo host) até o runtime matar a execução aos 60 s. A tela não
  // limita, mas a API é mais estrita de propósito: nenhuma automação legítima precisa de mais de 20.
  if (actionsJson.length > MAX_TRIGGER_ACTIONS) {
    throw errors.invalid(`actions deve ter no máximo ${MAX_TRIGGER_ACTIONS} ações.`, { field: 'actions' })
  }

  return actionsJson.map((raw, index) => {
    const path = `actions[${index}]`
    if (!isPlainObject(raw)) throw errors.invalid(`${path} deve ser um objeto.`, { field: path })

    const unknownKeys = Object.keys(raw).filter((key) => key !== 'action_type' && key !== 'action_payload')
    if (unknownKeys.length > 0) {
      throw errors.invalid(`${path} tem campo(s) desconhecido(s): ${unknownKeys.join(', ')}.`, { field: path })
    }

    const { action_type, action_payload } = raw
    if (typeof action_type !== 'string' || !(TRIGGER_ACTION_TYPES as readonly string[]).includes(action_type)) {
      throw errors.invalid(`${path}.action_type deve ser um de: ${TRIGGER_ACTION_TYPES.join(', ')}.`, { field: `${path}.action_type` })
    }
    const actionType = action_type as TriggerActionType

    if (!isActionAllowedForEvent(eventType, actionType)) {
      throw errors.invalid(`A ação "${actionType}" não é permitida para o evento "${eventType}".`, { field: `${path}.action_type` })
    }

    return { action_type: actionType, action_payload: validateTriggerPayload(actionType, action_payload) }
  })
}
