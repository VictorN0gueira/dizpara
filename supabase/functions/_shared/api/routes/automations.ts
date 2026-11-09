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
// (legado + array) como estão no banco. POST e PATCH são quem recalculam o espelho a
// partir de `actions[0]` a cada criação/edição que toque `actions` (Ruling R2) -- um
// PATCH que não envia `actions` deixa os 2 campos legados intocados (nunca os
// recomputa a partir de um valor que não mudou). DELETE não tem nenhuma checagem de
// FK: nenhuma tabela referencia `triggers.id` (confirmado via grep em todas as
// migrations), então basta descartar `is_system` antes de apagar.
//
// `is_system` (automação padrão do sistema, ex.: o qualificador de IA seed) é
// SOMENTE LEITURA via esta API -- a RLS já bloqueia UPDATE/DELETE de qualquer linha
// `is_system = true` (`triggers_no_edit_system_core`/`triggers_no_delete_system`).
// PATCH e DELETE carregam a linha primeiro (404 de outra org/inexistente) e SÓ
// DEPOIS checam `is_system` -> 403, incondicional (pra QUALQUER forma de corpo no
// PATCH, e sem exceção nenhuma no DELETE). POST nunca cria uma linha
// `is_system = true`: a whitelist de corpo (Ruling R12) rejeita um cliente que tente
// enviar essa chave, então o default do banco (`false`) sempre vale. GET (lista E
// detalhe) NÃO tem restrição nenhuma de is_system -- uma linha assim continua
// aparecendo normalmente, exatamente como a UI já mostra (com um selo "Sistema" lá,
// mas sem escondê-la da lista).
//
// `ai_qualify_lead` tem um gate de plano (só `plan = 'basico'` é bloqueado, e só
// quando a automação está `enabled = true` com essa ação presente -- não "Pro/
// Business exigido" como a prosa do plano sugere; `'inicial'`/Starter NUNCA é
// bloqueado). POST e PATCH (esta tarefa) reimplementam esse gate explicitamente em
// TypeScript porque o gateway escreve como `service_role` e a RLS correspondente
// (`triggers_ai_qualify_insert_gate`/`triggers_ai_qualify_update_gate`) nunca chega a
// rodar -- ver findings §5. No PATCH o gate avalia o estado RESOLVIDO (corpo mesclado
// com a linha existente): `actions`/`enabled` ausentes do corpo herdam o valor já
// gravado, então uma org 'basico' não escapa do gate só por omitir um dos dois campos
// no mesmo PATCH que tenta adquirir `ai_qualify_lead`. Mover PARA FORA dessa ação, ou
// só desabilitar a automação, nunca é bloqueado em nenhum plano.
//
// COLUNAS que NÃO saem: `org_id` (já é a organização do token, mesma convenção de
// `EMAIL_CONFIG_COLUMNS` em email-configs.ts) e `scheduled_claimed_at` (lock interno
// do cron do `trigger-processor` pra reivindicar um disparo agendado -- nem está no
// tipo TS `DbTrigger`, nunca deve ser exposto a um consumidor da API).

import { created, deleted, isUuid, keysetOrFilter, list, ok, pageResult, parsePage } from '../http.ts'
import { unwrap } from '../db-errors.ts'
import { assertUrlResolvesPublic, type HostClassifier } from '../webhook-target.ts'
import {
  TRIGGER_EVENT_TYPES,
  validateTriggerActions,
  validateTriggerCondition,
  type TriggerAction,
  type TriggerActionType,
  type TriggerEventType,
} from '../validators/automation-schema.ts'
import { assertCanExportLeads, defineRoute, errors, type ApiContext, type ApiResult, type RouteDef } from '../types.ts'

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

/** Teto de destinos de webhook DISTINTOS (por host) numa requisição: cada host novo pode custar 2 consultas de DNS. */
export const MAX_WEBHOOK_HOSTS = 10

const isHttpUrl = (url: string): boolean => {
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return url
  }
}

/**
 * Guard da ação `send_webhook` no CADASTRO (POST e PATCH com `actions`), da checagem mais barata à que usa rede:
 * 1) a ação envia nome, e-mail, telefone, tags e score do lead a uma URL de fora, então exige o mesmo que a
 *    exportação de leads e os webhooks de saída (`leads:read` no token + permissão de exportar do dono);
 * 2) teto de MAX_WEBHOOK_HOSTS destinos distintos -- sem ele cabem ~11 mil ações no corpo de 1 MiB, que viram
 *    ~22 mil consultas de DNS simultâneas no runtime compartilhado;
 * 3) destino público: o despacho (trigger-processor, isPublicHttpUrlResolved) recusa em silêncio host interno,
 *    então sem isto a API/MCP criaria uma automação que NASCE morta. Mesma regra nas duas pontas (url-guard.ts);
 *    só barra o que nunca funcionaria, domínio ainda sem DNS passa. Uma consulta por host (dedupe por hostname).
 * A tela aceita qualquer URL e não exige a permissão, por isso o PATCH só confere quando envia `actions`: o que
 * já está gravado não é reavaliado.
 */
export async function assertWebhookActionsAllowed(
  ctx: Pick<ApiContext, 'canExportLeads' | 'scopes'>,
  actions: readonly TriggerAction[],
  classify?: HostClassifier,
): Promise<void> {
  const alvos = distinctByHost(
    actions.flatMap((action, index) => (action.action_type === 'send_webhook' ? [{ url: String(action.action_payload.url), index }] : [])),
  )
  if (alvos.length === 0) return

  assertCanExportLeads(ctx)
  await assertTargetsPublic(alvos, {
    noun: 'webhook',
    subject: 'A URL da ação send_webhook',
    fieldOf: (index) => `actions[${index}].action_payload.url`,
    classify,
  })
}

/**
 * Guard da `media_url` das ações `send_whatsapp` no CADASTRO: ela é baixada pela EVOLUTION, fora do filtro de egress,
 * e o motor (media-url-guard.ts) descarta em silêncio a mídia que não for pública. Mesma regra e mesmos tetos do
 * `send_webhook`, para não criar automação cuja mídia nunca seria enviada. Vazio é aceito: a tela grava `""` quando o
 * usuário apaga o campo, e ler a automação e devolver as ações num PATCH não pode virar 400. Não há exigência de
 * `leads:read`: a mídia sai da org, não os dados de lead.
 */
export async function assertMediaActionsAllowed(actions: readonly TriggerAction[], classify?: HostClassifier): Promise<void> {
  const todos = actions.flatMap((action, index) => {
    if (action.action_type !== 'send_whatsapp') return []
    const url = typeof action.action_payload.media_url === 'string' ? action.action_payload.media_url.trim() : ''
    return url ? [{ url, index }] : []
  })

  // Antes da rede E antes de deduplicar por host: texto que nem é URL http(s) não pode receber a mensagem enganosa de
  // "IP privado", e uma 2ª mídia `ftp://` com o MESMO host de uma 1ª válida não pode sumir no dedupe (o motor a
  // descartaria em silêncio: recurso que nasce morto).
  for (const { url, index } of todos) {
    if (!isHttpUrl(url)) {
      throw errors.invalid('A URL da mídia da ação send_whatsapp deve ser uma URL http(s) válida.', {
        field: `actions[${index}].action_payload.media_url`,
      })
    }
  }
  const alvos = distinctByHost(todos)
  if (alvos.length === 0) return
  await assertTargetsPublic(alvos, {
    noun: 'mídia',
    subject: 'A URL da mídia da ação send_whatsapp',
    fieldOf: (index) => `actions[${index}].action_payload.media_url`,
    classify,
  })
  // Mesma regra do envio (allowedMediaUrl): porta fora de 80/443 e credenciais na URL são recusadas, senão a automação
  // nasceria aceita e o motor descartaria a mídia em silêncio. Vem DEPOIS da classificação do host (um host interno com
  // porta, como `kong:8000`, merece a mensagem específica de rede interna) e percorre TODAS as ações, não só os hosts
  // distintos: duas mídias no mesmo host com portas diferentes não podem se esconder no dedupe.
  for (const { url, index } of todos) {
    const parsed = new URL(url)
    if (parsed.port !== '' || parsed.username !== '' || parsed.password !== '') {
      throw errors.invalid('A URL da mídia da ação send_whatsapp não pode usar porta diferente de 80 ou 443 nem credenciais.', {
        field: `actions[${index}].action_payload.media_url`,
      })
    }
  }
}

interface Alvo {
  url: string
  index: number
}

/** Um alvo por hostname, na ordem de índice: a primeira ocorrência vence, então o erro aponta a ação de menor índice. */
function distinctByHost(alvos: readonly Alvo[]): Alvo[] {
  const porHost = new Map<string, Alvo>()
  for (const alvo of alvos) {
    const host = hostOf(alvo.url)
    if (!porHost.has(host)) porHost.set(host, alvo)
  }
  return [...porHost.values()]
}

/** Teto de hosts distintos (400 antes de qualquer DNS) e depois o destino público, uma consulta por host. */
async function assertTargetsPublic(
  alvos: readonly Alvo[],
  opts: { noun: string; subject: string; fieldOf: (index: number) => string; classify?: HostClassifier },
): Promise<void> {
  if (alvos.length > MAX_WEBHOOK_HOSTS) {
    throw errors.invalid(`Use no máximo ${MAX_WEBHOOK_HOSTS} destinos de ${opts.noun} distintos por automação.`, { field: 'actions' })
  }
  // allSettled (e não Promise.all): o erro vem do destino de MENOR índice, e não de quem terminou o DNS primeiro.
  const resultados = await Promise.allSettled(
    alvos.map(({ url, index }) =>
      assertUrlResolvesPublic(url, { subject: opts.subject, field: opts.fieldOf(index), classify: opts.classify }),
    ),
  )
  const primeiraFalha = resultados.find((r): r is PromiseRejectedResult => r.status === 'rejected')
  if (primeiraFalha) throw primeiraFalha.reason
}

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

  // Depois do gate de plano (checagem pura, barata) e antes de qualquer chamada ao banco: a checagem de
  // destino do send_webhook pode resolver DNS.
  await assertWebhookActionsAllowed(ctx, actions)
  await assertMediaActionsAllowed(actions)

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

// Únicas 5 chaves que um cliente pode enviar no corpo de edição -- mesmo conjunto
// do CREATE_ALLOWED_KEYS acima (Ruling R12 vale igual aqui: deixar passar
// `is_system`, `action_type`/`action_payload` crus etc. abriria a mesma brecha de
// mass-assignment que o POST já fecha). `enabled` pode ser editado sozinho (o
// padrão de "ativar/desativar" que a tela usa via `toggleMutation`, Ruling R13).
const PATCH_ALLOWED_KEYS = new Set(['name', 'event_type', 'conditions', 'actions', 'enabled'])

async function handleUpdate(ctx: ApiContext): Promise<ApiResult> {
  const id = requireUuid(ctx.params.id, 'ID da automação')
  // 404 pra id de outra org/inexistente (findAutomation) ANTES de qualquer outra
  // checagem -- mesma ordem "carrega primeiro, autoriza depois" de smart-lists.ts.
  const existing = await findAutomation(ctx, id)

  // is_system (findings §6, Ruling R4): bloqueia QUALQUER PATCH incondicionalmente,
  // mesmo antes de ler o corpo da requisição -- a RLS que isso replica
  // (`triggers_no_edit_system_core`) bloqueia UPDATE de uma linha is_system=true sem
  // nenhum carve-out por campo, e o caminho sancionado pra pausar uma automação de
  // sistema é uma RPC totalmente diferente (`set_system_trigger_paused`, grava
  // `paused_by_admin`, não `enabled`), fora do escopo desta API (findings §6).
  if (existing.is_system) {
    throw errors.forbidden('Esta automação é um gatilho do sistema e não pode ser editada pela API.')
  }

  const body = await ctx.body()
  const unknownKeys = Object.keys(body).filter((key) => !PATCH_ALLOWED_KEYS.has(key))
  if (unknownKeys.length > 0) {
    throw errors.invalid(`Campo(s) desconhecido(s): ${unknownKeys.join(', ')}.`, { field: unknownKeys.join(',') })
  }
  if (Object.keys(body).length === 0) throw errors.invalid('Envie ao menos um campo para alterar.')

  // Ruling R13: a tela real NUNCA muda event_type sem reenviar conditions/actions
  // frescos no mesmo payload (handleSave monta um objeto só, usado tanto pro INSERT
  // quanto pro UPDATE) -- só o toggle enabled-only é genuinamente um PATCH parcial
  // mais estreito. Exigir os 3 juntos aqui impede a tripla (event_type, conditions,
  // actions) de ficar numa forma que a UI nunca produziria (ex.: scheduled sem
  // run_at por conditions terem sobrado de um event_type anterior).
  if (body.event_type !== undefined && (body.conditions === undefined || body.actions === undefined)) {
    throw errors.invalid('Ao alterar event_type, conditions e actions também precisam ser enviados.', { field: 'event_type' })
  }

  const patch: Record<string, unknown> = {}

  if (body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name) throw errors.invalid('name não pode ser vazio.', { field: 'name' })
    if (name.length > MAX_NAME_LENGTH) {
      throw errors.invalid(`name deve ter no máximo ${MAX_NAME_LENGTH} caracteres.`, { field: 'name' })
    }
    patch.name = name
  }

  // event_type ausente do corpo -> conditions/actions (se enviados isoladamente)
  // validam contra o event_type EXISTENTE da linha, nunca um default qualquer.
  let eventType = existing.event_type
  if (body.event_type !== undefined) {
    if (typeof body.event_type !== 'string' || !(TRIGGER_EVENT_TYPES as readonly string[]).includes(body.event_type)) {
      throw errors.invalid(`event_type deve ser um de: ${TRIGGER_EVENT_TYPES.join(', ')}.`, { field: 'event_type' })
    }
    eventType = body.event_type as TriggerEventType
    patch.event_type = eventType
  }

  if (body.conditions !== undefined) {
    patch.conditions = validateTriggerCondition(eventType, body.conditions)
  }

  // resolvedActions começa como as ações JÁ GRAVADAS -- só é substituído se o corpo
  // realmente enviar `actions` (nunca um PATCH que só mexe em `name`/`enabled`).
  let resolvedActions = existing.actions
  if (body.actions !== undefined) {
    resolvedActions = validateTriggerActions(eventType, body.actions)
    patch.actions = resolvedActions
    // Dual-write (Ruling R2): um PATCH que muda `actions` tem que recomputar os 2
    // espelhos legados a partir da NOVA actions[0], nunca deixá-los apontando pra
    // uma ação que não existe mais no array.
    const firstAction = resolvedActions[0]
    patch.action_type = firstAction.action_type
    patch.action_payload = firstAction.action_payload
  }

  let enabled = existing.enabled
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') throw errors.invalid('enabled deve ser um booleano.', { field: 'enabled' })
    enabled = body.enabled
    patch.enabled = enabled
  }

  // Gate de plano do ai_qualify_lead (findings §5, Ruling R3) sobre o estado
  // RESOLVIDO -- merge do corpo do PATCH com a linha existente ANTES de avaliar,
  // nunca o corpo cru isolado. Sem o merge, uma org 'basico' escaparia do gate só
  // por não reenviar `actions`/`enabled` no mesmo PATCH que tenta adquirir
  // ai_qualify_lead (ex.: mudar só event_type+conditions+actions pra
  // message_received+{}+[ai_qualify_lead] numa linha que antes não tinha essa
  // ação). Mover PARA FORA de ai_qualify_lead nunca é bloqueado (actions resolvido
  // sem essa ação não casa a condição), nem desabilitar (enabled resolvido false).
  if (ctx.plan === 'basico' && enabled && resolvedActions.some((action) => action.action_type === 'ai_qualify_lead')) {
    throw errors.planLimit('Qualificação por IA não está disponível no plano Básico. Faça upgrade para o plano Starter, Pro ou Business.')
  }

  // Só quando o PATCH envia `actions`: o que já está gravado (inclusive uma URL aceita pela tela) não é
  // reavaliado, senão renomear ou ativar uma automação antiga passaria a falhar.
  if (body.actions !== undefined) {
    await assertWebhookActionsAllowed(ctx, resolvedActions)
    await assertMediaActionsAllowed(resolvedActions)
  }

  // Uma chamada só (update+select): a linha já foi confirmada existente/desta org
  // pelo findAutomation acima, então não precisa do dance de 2 passos (update,
  // depois reload) que smart-lists.ts usa. `patch` nunca inclui `updated_at` --
  // `touch_triggers_updated_at` (BEFORE UPDATE, migration 012) já grava sozinho.
  // `enforce_triggers_limit` é BEFORE INSERT only (findings §8, nunca dispara
  // aqui); `enforce_official_automations_limit` É BEFORE INSERT OR UPDATE (Ruling
  // R11) e já cai no branch genérico `plan_limit_exceeded` de mapRpcError, sem
  // código especial nenhum.
  const row = unwrap(
    await ctx.sb.from('triggers').update(patch).eq('id', id).eq('org_id', ctx.orgId)
      .select(TRIGGER_COLUMNS).maybeSingle(),
  ) as TriggerRow | null
  // Corrida rara: a automação foi excluída entre o load acima e este UPDATE.
  if (!row) throw errors.notFound('Automação')

  ctx.audit({
    action: 'automation_updated',
    entityName: row.name,
    metadata: { automation_id: id, changed: Object.keys(patch) },
  })
  return ok(row)
}

async function handleDelete(ctx: ApiContext): Promise<ApiResult> {
  const id = requireUuid(ctx.params.id, 'ID da automação')
  // 404 pra id de outra org/inexistente (findAutomation) ANTES de qualquer outra
  // checagem -- mesma ordem "carrega primeiro, autoriza depois" do PATCH acima.
  const existing = await findAutomation(ctx, id)

  // is_system (findings §6): bloqueia QUALQUER DELETE incondicionalmente, mesma
  // regra que a RLS `triggers_no_delete_system` já aplicaria se o gateway não
  // escrevesse como service_role -- sem carve-out, sem checagem adicional.
  if (existing.is_system) {
    throw errors.forbidden('Esta automação é um gatilho do sistema e não pode ser excluída pela API.')
  }

  // Sem checagem de FK: nenhuma tabela referencia `triggers.id` (confirmado via grep
  // em todas as migrations), então, uma vez descartado is_system, apagar é sempre
  // seguro -- ao contrário de groups.ts, que precisa checar uso por campanha
  // recorrente antes do DELETE.
  const removed = unwrap(
    await ctx.sb.from('triggers').delete().eq('id', id).eq('org_id', ctx.orgId).select('id'),
  ) as unknown[] | null
  // Corrida rara: a automação foi excluída entre o load acima e este DELETE.
  if (!removed || removed.length === 0) throw errors.notFound('Automação')

  ctx.audit({
    action: 'automation_deleted',
    entityName: existing.name,
    metadata: { automation_id: id, event_type: existing.event_type },
  })
  return deleted(id)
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

  defineRoute({
    method: 'PATCH',
    path: '/automations/:id',
    scope: 'automations:write',
    rateClass: 'write',
    // 'none': PATCH com :id já identifica o recurso -- reenviar o mesmo corpo numa
    // retentativa é naturalmente idempotente, mesma convenção de groups.ts/
    // smart-lists.ts's próprio PATCH /:id.
    idempotency: 'none',
    summary: 'Edita uma automação clássica (nome, condições, ações, event_type ou enabled) -- is_system é somente leitura',
    handler: handleUpdate,
  }),

  defineRoute({
    method: 'DELETE',
    path: '/automations/:id',
    scope: 'automations:write',
    rateClass: 'write',
    // 'none': um DELETE retentado contra um id já excluído naturalmente dá 404 na
    // retentativa -- mesma convenção do DELETE /groups/:id.
    idempotency: 'none',
    summary: 'Exclui uma automação clássica -- is_system não pode ser excluída pela API',
    handler: handleDelete,
  }),
]
