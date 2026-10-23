// Automações CLÁSSICAS (tabela `triggers`): o motor de gatilho+ação mais antigo do
// produto (tela /automations, `Automations.tsx`) -- "se `event_type` acontecer E
// `conditions` baterem, execute as `actions`". Flows PLUS (`flow_automations`, o
// editor visual de nós) é um motor TOTALMENTE separado e está FORA do escopo desta
// API -- não confundir os dois.
//
// EVENT_TYPE (6): lead_created, lead_status_changed, scheduled, form_submitted,
// tag_added, message_received. ACTION_TYPE (10): send_whatsapp, send_email, add_tag,
// change_status, remove_tag, add_note, send_webhook, assign_to_group, update_score,
// ai_qualify_lead. Lista autoritativa (CHECK constraints vivos): `TRIGGER_EVENT_TYPES`/
// `TRIGGER_ACTION_TYPES` em `../validators/automation-schema.ts` (Task 2).
//
// `actions` é um array jsonb com N ações por trigger (um trigger, várias ações);
// `action_type`/`action_payload` são colunas LEGADAS que sempre espelham `actions[0]`
// pra retrocompatibilidade (Automations.tsx:453, "Mantém action_type/action_payload
// com a 1ª ação"). GET (lista/detalhe) é SOMENTE LEITURA -- só devolve os dois lados
// (legado + array) como estão no banco. POST (esta tarefa) é quem recalcula o espelho
// a partir de `actions[0]` a cada criação (Ruling R2); PATCH (Task 5) ainda não existe.
//
// `is_system` (automação padrão do sistema, ex.: o qualificador de IA seed) é
// SOMENTE LEITURA via esta API -- a RLS já bloqueia UPDATE/DELETE de qualquer linha
// `is_system = true` (`triggers_no_edit_system_core`/`triggers_no_delete_system`), e
// Tasks 5/6 (PATCH/DELETE) devem devolver 403 pra essas linhas depois de carregá-las.
// POST nunca cria uma linha `is_system = true`: a whitelist de corpo (Ruling R12)
// rejeita um cliente que tente enviar essa chave, então o default do banco (`false`)
// sempre vale. GET (lista E detalhe) NÃO tem restrição nenhuma de is_system -- uma
// linha assim continua aparecendo normalmente, exatamente como a UI já mostra (com um
// selo "Sistema" lá, mas sem escondê-la da lista).
//
// `ai_qualify_lead` tem um gate de plano (só `plan = 'basico'` é bloqueado, e só
// quando a automação está `enabled = true` com essa ação presente -- não "Pro/
// Business exigido" como a prosa do plano sugere; `'inicial'`/Starter NUNCA é
// bloqueado). POST (esta tarefa) reimplementa esse gate explicitamente em TypeScript
// porque o gateway escreve como `service_role` e a RLS correspondente
// (`triggers_ai_qualify_insert_gate`) nunca chega a rodar -- ver findings §5.
//
// COLUNAS que NÃO saem: `org_id` (já é a organização do token, mesma convenção de
// `EMAIL_CONFIG_COLUMNS` em email-configs.ts) e `scheduled_claimed_at` (lock interno
// do cron do `trigger-processor` pra reivindicar um disparo agendado -- nem está no
// tipo TS `DbTrigger`, nunca deve ser exposto a um consumidor da API).

import { created, isUuid, keysetOrFilter, list, ok, pageResult, parsePage } from '../http.ts'
import { unwrap } from '../db-errors.ts'
import {
  TRIGGER_EVENT_TYPES,
  validateTriggerActions,
  validateTriggerCondition,
  type TriggerAction,
  type TriggerActionType,
  type TriggerEventType,
} from '../validators/automation-schema.ts'
import { defineRoute, errors, type ApiContext, type ApiResult, type RouteDef } from '../types.ts'

// Espelha exatamente `DbTrigger` (src/shared/types/database.ts:1045-1063) MENOS
// `org_id` -- ver findings §1 e o comentário acima pro porquê de cada exclusão.
const TRIGGER_COLUMNS = [
  'id', 'name', 'event_type', 'conditions', 'action_type', 'action_payload',
  'actions', 'enabled', 'is_system', 'is_seed_default', 'paused_by_admin',
  'last_run_at', 'run_count', 'created_by', 'created_at', 'updated_at',
].join(',')

interface TriggerRow {
  id: string
  name: string
  event_type: TriggerEventType
  conditions: Record<string, unknown>
  action_type: TriggerActionType
  action_payload: Record<string, unknown>
  actions: TriggerAction[]
  enabled: boolean
  is_system: boolean
  is_seed_default: boolean
  paused_by_admin: boolean
  last_run_at: string | null
  run_count: number
  created_by: string | null
  created_at: string
  updated_at: string
}

function requireUuid(value: string, what: string): string {
  if (!isUuid(value)) throw errors.invalid(`${what} inválido.`)
  return value
}

async function findAutomation(ctx: ApiContext, id: string): Promise<TriggerRow> {
  const row = unwrap(
    await ctx.sb.from('triggers').select(TRIGGER_COLUMNS).eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
  ) as TriggerRow | null
  if (!row) throw errors.notFound('Automação')
  return row
}

// Únicas 5 chaves que um cliente pode enviar no corpo de criação. Qualquer outra
// (`org_id`, `created_by`, `is_system`, `is_seed_default`, `paused_by_admin`,
// `run_count`, `last_run_at`, `scheduled_claimed_at`, `action_type`, `action_payload`,
// `id`...) é REJEITADA com 400, nunca ignorada em silêncio (Ruling R12) -- deixar
// passar `is_system: true`, por exemplo, deixaria o cliente criar uma automação imune
// ao `enforce_triggers_limit` (cuja primeira linha é `IF NEW.is_system THEN RETURN
// NEW`, findings §8) e também imune pra sempre ao 403 de PATCH/DELETE da Task 5/6.
// Não dá pra expressar isso com um único `s.object({...})`: `actions` precisa aceitar
// um ARRAY jsonb bruto, e o único primitivo livre de `s.object()` (`s.json()`)
// rejeita array por construção (`validate.ts`, a checagem `Array.isArray(value)` early
// return) -- daí este whitelist artesanal, no mesmo espírito do `parseRule` de
// `smart-lists.ts` e do checador estrutural de `template_bindings` da Task 2.
const CREATE_ALLOWED_KEYS = new Set(['name', 'event_type', 'conditions', 'actions', 'enabled'])

/** Teto defensivo, não uma regra confirmada na UI (que só rejeita nome vazio, Automations.tsx:353). */
const MAX_NAME_LENGTH = 200

async function handleCreate(ctx: ApiContext): Promise<ApiResult> {
  const body = await ctx.body()
  const unknownKeys = Object.keys(body).filter((key) => !CREATE_ALLOWED_KEYS.has(key))
  if (unknownKeys.length > 0) {
    throw errors.invalid(`Campo(s) desconhecido(s): ${unknownKeys.join(', ')}.`, { field: unknownKeys.join(',') })
  }

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name) throw errors.invalid('name é obrigatório.', { field: 'name' })
  if (name.length > MAX_NAME_LENGTH) {
    throw errors.invalid(`name deve ter no máximo ${MAX_NAME_LENGTH} caracteres.`, { field: 'name' })
  }

  if (typeof body.event_type !== 'string' || !(TRIGGER_EVENT_TYPES as readonly string[]).includes(body.event_type)) {
    throw errors.invalid(`event_type deve ser um de: ${TRIGGER_EVENT_TYPES.join(', ')}.`, { field: 'event_type' })
  }
  const eventType = body.event_type as TriggerEventType

  let enabled = true
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') throw errors.invalid('enabled deve ser um booleano.', { field: 'enabled' })
    enabled = body.enabled
  }

  // Delegado à Task 2 (funções puras, sem acesso a banco) -- cada uma lança ApiError(400)
  // sozinha se a forma não bater com o event_type pedido.
  const conditions = validateTriggerCondition(eventType, body.conditions ?? {})
  const actions = validateTriggerActions(eventType, body.actions)

  // Gate de plano do ai_qualify_lead (findings §5, Ruling R3) -- depois da validação
  // (pra julgar os valores RESOLVIDOS/canônicos de actions/enabled, não o corpo cru),
  // antes de qualquer chamada ao banco. Reimplementa em TypeScript exatamente a RLS
  // `triggers_ai_qualify_insert_gate`, que nunca roda porque o gateway escreve como
  // service_role: sem isso uma org 'basico' usaria a API pra criar o que a tela nunca
  // deixaria. 'inicial' (Starter) nunca é bloqueado -- é o oposto do que a prosa do
  // plano original sugere.
  if (ctx.plan === 'basico' && enabled && actions.some((action) => action.action_type === 'ai_qualify_lead')) {
    throw errors.planLimit('Qualificação por IA não está disponível no plano Básico. Faça upgrade para o plano Starter, Pro ou Business.')
  }

  // Dual-write (Ruling R2): action_type/action_payload são sempre o espelho de
  // actions[0], nunca um valor independente -- mesma regra de Automations.tsx:453.
  const firstAction = actions[0]
  // `enforce_triggers_limit` e `enforce_official_automations_limit` (Ruling R11, 2
  // triggers BEFORE INSERT distintos) já caem no branch genérico
  // `hint.startsWith('plan_limit_exceeded')` de mapRpcError -- nenhum código especial
  // precisa existir aqui pra nenhum dos dois, só o `unwrap` de sempre.
  const row = unwrap(
    await ctx.sb.from('triggers').insert({
      org_id: ctx.orgId,
      created_by: ctx.userId,
      name,
      event_type: eventType,
      conditions,
      action_type: firstAction.action_type,
      action_payload: firstAction.action_payload,
      actions,
      enabled,
    }).select(TRIGGER_COLUMNS).single(),
  ) as TriggerRow

  ctx.audit({
    action: 'automation_created',
    entityName: row.name,
    metadata: { automation_id: row.id, event_type: row.event_type },
  })
  return created(row)
}

export const automationRoutes: RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/automations',
    scope: 'automations:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Lista as automações clássicas (gatilho+ação) da organização, paginado por cursor',
    handler: async (ctx) => {
      const page = parsePage(ctx.query)
      let query = ctx.sb.from('triggers').select(TRIGGER_COLUMNS)
        .eq('org_id', ctx.orgId)
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .limit(page.limit + 1)
      if (page.cursor) query = query.or(keysetOrFilter(page.cursor))

      const rows = (unwrap(await query) as TriggerRow[] | null) ?? []
      const { items, nextCursor } = pageResult(rows, page.limit)
      return list(items, { nextCursor })
    },
  }),

  defineRoute({
    method: 'GET',
    path: '/automations/:id',
    scope: 'automations:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Detalhe de uma automação clássica (condições, ações e o espelho legado action_type/action_payload)',
    handler: async (ctx) => {
      const id = requireUuid(ctx.params.id, 'ID da automação')
      return ok(await findAutomation(ctx, id))
    },
  }),

  defineRoute({
    method: 'POST',
    path: '/automations',
    scope: 'automations:write',
    rateClass: 'write',
    // 'optional': mesma convenção de POST /groups -- um cliente que reenvia a mesma
    // Idempotency-Key depois de um timeout pode fazê-lo com segurança, mas não é
    // obrigatório enviar uma.
    idempotency: 'optional',
    summary: 'Cria uma automação clássica (gatilho+ação) -- bloqueia ai_qualify_lead habilitado no plano Básico',
    handler: handleCreate,
  }),
]
