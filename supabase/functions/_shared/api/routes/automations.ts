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
// com a 1ª ação"). Esta rota é SOMENTE LEITURA -- não escreve em nenhuma coluna, só
// devolve os dois lados (legado + array) como estão no banco; recalcular o espelho
// em INSERT/UPDATE é responsabilidade de Tasks 4/5 (POST/PATCH), não desta tarefa.
//
// `is_system` (automação padrão do sistema, ex.: o qualificador de IA seed) é
// SOMENTE LEITURA via esta API -- a RLS já bloqueia UPDATE/DELETE de qualquer linha
// `is_system = true` (`triggers_no_edit_system_core`/`triggers_no_delete_system`), e
// Tasks 5/6 (PATCH/DELETE) devem devolver 403 pra essas linhas depois de carregá-las.
// GET (esta tarefa, lista E detalhe) NÃO tem essa restrição -- uma linha is_system
// continua aparecendo normalmente, exatamente como a UI já mostra (com um selo
// "Sistema" lá, mas sem escondê-la da lista).
//
// `ai_qualify_lead` tem um gate de plano (só `plan = 'basico'` é bloqueado, e só
// quando a automação está `enabled = true` com essa ação presente -- não "Pro/
// Business exigido" como a prosa do plano sugere) -- isso só importa pra Tasks 4/5
// (escrita); esta rota nunca filtra nem rejeita por causa dele.
//
// COLUNAS que NÃO saem: `org_id` (já é a organização do token, mesma convenção de
// `EMAIL_CONFIG_COLUMNS` em email-configs.ts) e `scheduled_claimed_at` (lock interno
// do cron do `trigger-processor` pra reivindicar um disparo agendado -- nem está no
// tipo TS `DbTrigger`, nunca deve ser exposto a um consumidor da API).

import { isUuid, keysetOrFilter, list, ok, pageResult, parsePage } from '../http.ts'
import { unwrap } from '../db-errors.ts'
import type { TriggerAction, TriggerActionType, TriggerEventType } from '../validators/automation-schema.ts'
import { defineRoute, errors, type ApiContext, type RouteDef } from '../types.ts'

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
]
