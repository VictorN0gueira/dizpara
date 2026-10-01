import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { handleAccountUpdate } from './account-update.ts'

// Fake supabase com dispatch por tabela + matcher genérico de filtros --
// necessário porque handleAccountUpdate/pauseCampaignsForDegradedInstance
// tocam 4 tabelas diferentes (whatsapp_instances, notifications, campaigns
// duas vezes com filtros distintos, campaign_instance_configs), incompatível
// com o padrão de stub "encadeia e resolve sempre igual" já usado em
// window-check.test.ts (que só toca 1 tabela). Cada chamada de `.eq()`/`.in()`
// acumula um filtro; ao ser resolvido (via `.then()`, que o supabase-js real
// também expõe -- o builder é "thenable"), os filtros acumulados são
// aplicados contra as fixtures em memória, imitando o comportamento real do
// Postgrest o suficiente pra este teste.

interface Filters {
  // deno-lint-ignore no-explicit-any
  [key: string]: any
}

// deno-lint-ignore no-explicit-any
function matchesFilters(row: Record<string, any>, filters: Filters): boolean {
  for (const [key, val] of Object.entries(filters)) {
    if (val && typeof val === 'object' && 'in' in val) {
      if (!val.in.includes(row[key])) return false
    } else if (row[key] !== val) {
      return false
    }
  }
  return true
}

interface FakeState {
  instances: { id: string; org_id: string; waba_id: string; provider: string; phone_number_id?: string }[]
  campaigns: { id: string; org_id: string; whatsapp_instance_id: string | null; status: string }[]
  configs: { campaign_id: string; instance_id: string }[]
  // deno-lint-ignore no-explicit-any
  notifications: Record<string, any>[]
  pausedIds: string[]
  // Task C3 (blindagem Tech Provider): platform_admins/profiles usados por
  // notifyPlatformAdminsOfUnrecognizedAccountEvent -- default vazio pra não
  // quebrar os testes existentes (payload não reconhecido sem nenhum
  // platform_admin cadastrado = 0 notificações, comportamento anterior).
  platformAdmins: { user_id: string }[]
  profiles: { id: string; org_id: string }[]
  // Achado de revisão (MEDIUM): captura as chamadas de logError (insert em
  // platform_error_log) pra permitir asserção simples nos 2 branches novos
  // do Bloco 7 (payload sem sinal reconhecível / waba_id ambíguo).
  // deno-lint-ignore no-explicit-any
  errorLogs: Record<string, any>[]
  // Achado 3 (auditoria LOW, 2026-09-23): controla o retorno simulado de
  // check_webhook_rate_limit -- default "dentro do limite, sem erro" pra
  // não quebrar os testes existentes (que não conhecem rate limit).
  rateLimitOk: boolean
  rateLimitError: { message: string } | null
  // deno-lint-ignore no-explicit-any
  rateLimitCalls: Record<string, any>[]
}

function makeFakeState(): FakeState {
  return {
    instances: [], campaigns: [], configs: [], notifications: [], pausedIds: [], errorLogs: [],
    rateLimitOk: true, rateLimitError: null, rateLimitCalls: [],
    platformAdmins: [], profiles: [],
  }
}

// deno-lint-ignore no-explicit-any
function makeFakeSupabase(state: FakeState): any {
  return {
    // Achado 3: handleAccountUpdate agora chama check_webhook_rate_limit
    // via .rpc() -- sem este stub, todo teste existente quebraria com
    // "supabase.rpc is not a function".
    // deno-lint-ignore no-explicit-any
    rpc(fnName: string, params: Record<string, any>) {
      if (fnName === 'check_webhook_rate_limit') {
        state.rateLimitCalls.push(params)
        return Promise.resolve({ data: state.rateLimitError ? null : state.rateLimitOk, error: state.rateLimitError })
      }
      throw new Error(`rpc inesperada no fakeSupabase: ${fnName}`)
    },
    from(table: string) {
      const filters: Filters = {}
      // deno-lint-ignore no-explicit-any
      let updatePatch: Record<string, any> | null = null
      // deno-lint-ignore no-explicit-any
      let insertRow: Record<string, any> | null = null
      let isMaybeSingle = false

      const resolve = () => {
        if (table === 'whatsapp_instances') {
          if (updatePatch) return { error: null }
          const matches = state.instances.filter((i) => matchesFilters(i, filters))
          return isMaybeSingle ? { data: matches[0] ?? null, error: null } : { data: matches, error: null }
        }
        if (table === 'notifications') {
          if (insertRow) {
            state.notifications.push(insertRow)
            return { error: null }
          }
          // SELECT de dedup (notifyOrgBillingFailure/notifyPlatformAdminsOfUnrecognizedAccountEvent):
          // ignora o filtro de tempo (gte, não aplicável em fixtures estáticas),
          // considera só org_id/category pra achar uma notificação "recente" já existente.
          const matches = state.notifications.filter((n) =>
            (filters.org_id === undefined || n.org_id === filters.org_id) &&
            (filters.category === undefined || n.category === filters.category),
          )
          return isMaybeSingle ? { data: matches[0] ?? null, error: null } : { data: matches, error: null }
        }
        if (table === 'platform_error_log') {
          // logError (_shared/log-error.ts) só faz um .insert() aqui -- não
          // precisa de matcher de filtro, só capturar a chamada e nunca lançar.
          state.errorLogs.push(insertRow ?? {})
          return { error: null }
        }
        if (table === 'campaign_instance_configs') {
          const matches = state.configs.filter((c) => matchesFilters(c, filters))
          return { data: matches, error: null }
        }
        if (table === 'campaigns') {
          if (updatePatch) {
            const ids: string[] = filters.id?.in ?? []
            state.pausedIds.push(...ids)
            return { error: null }
          }
          const matches = state.campaigns.filter((c) => matchesFilters(c, filters))
          return { data: matches.map((c) => ({ id: c.id })), error: null }
        }
        if (table === 'platform_admins') {
          // notifyPlatformAdminsOfUnrecognizedAccountEvent só faz .select('user_id')
          // sem filtro -- retorna todos os platform_admins mockados.
          return { data: state.platformAdmins, error: null }
        }
        if (table === 'profiles') {
          const matches = state.profiles.filter((p) => matchesFilters(p, filters))
          return { data: matches, error: null }
        }
        throw new Error(`tabela inesperada no fakeSupabase: ${table}`)
      }

      // deno-lint-ignore no-explicit-any
      const builder: any = {
        select() { return builder },
        eq(col: string, val: unknown) { filters[col] = val; return builder },
        in(col: string, vals: unknown[]) { filters[col] = { in: vals }; return builder },
        // gte/limit são no-op na fixture: o dedup de notifyPlatformAdminsOfUnrecognizedAccountEvent
        // filtra só por org_id/category (ver resolve() acima), sem comparação real de data.
        gte() { return builder },
        limit() { return builder },
        update(patch: Record<string, unknown>) { updatePatch = patch; return builder },
        insert(row: Record<string, unknown>) { insertRow = row; return builder },
        maybeSingle() { isMaybeSingle = true; return builder },
        // deno-lint-ignore no-explicit-any
        then(onFulfilled: any, onRejected: any) {
          return Promise.resolve(resolve()).then(onFulfilled, onRejected)
        },
      }
      return builder
    },
  }
}

const WABA_ID = 'waba-1'
const INSTANCE_ID = 'inst-red-1'
const ORG_ID = 'org-1'

function baseInstance() {
  return { id: INSTANCE_ID, org_id: ORG_ID, waba_id: WABA_ID, provider: 'meta_official' }
}

Deno.test('handleAccountUpdate - RED pausa campanha single-instance E multi-instância, com 1 unica notificacao', async () => {
  const state = makeFakeState()
  state.instances = [baseInstance()]
  state.campaigns = [
    { id: 'camp-direct-1', org_id: ORG_ID, whatsapp_instance_id: INSTANCE_ID, status: 'enviando' },
    { id: 'camp-direct-other-instance', org_id: ORG_ID, whatsapp_instance_id: 'outra-instancia', status: 'enviando' },
    { id: 'camp-multi-1', org_id: ORG_ID, whatsapp_instance_id: null, status: 'agendada' },
    { id: 'camp-multi-ja-pausada', org_id: ORG_ID, whatsapp_instance_id: null, status: 'pausada' },
  ]
  state.configs = [
    { campaign_id: 'camp-multi-1', instance_id: INSTANCE_ID },
    { campaign_id: 'camp-multi-ja-pausada', instance_id: INSTANCE_ID },
  ]
  const supabase = makeFakeSupabase(state)

  await handleAccountUpdate(supabase, WABA_ID, { quality_rating: 'RED' })

  // Só a campanha direta (mesma instância, status pausável) e a multi-instância
  // com status pausável entram -- a de outra instância e a já pausada, não.
  assertEquals(new Set(state.pausedIds), new Set(['camp-direct-1', 'camp-multi-1']))
  assertEquals(state.notifications.length, 1)
  assertEquals(state.notifications[0].type, 'error')
  assertEquals(state.notifications[0].org_id, ORG_ID)
})

Deno.test('handleAccountUpdate - YELLOW so notifica, nao pausa nada', async () => {
  const state = makeFakeState()
  state.instances = [baseInstance()]
  state.campaigns = [
    { id: 'camp-direct-1', org_id: ORG_ID, whatsapp_instance_id: INSTANCE_ID, status: 'enviando' },
  ]
  const supabase = makeFakeSupabase(state)

  await handleAccountUpdate(supabase, WABA_ID, { quality_rating: 'YELLOW' })

  assertEquals(state.pausedIds.length, 0)
  assertEquals(state.notifications.length, 1)
  assertEquals(state.notifications[0].type, 'warning')
  assertEquals(state.notifications[0].org_id, ORG_ID)
})

Deno.test('handleAccountUpdate - quality_rating normal (GREEN) nao notifica nem pausa', async () => {
  const state = makeFakeState()
  state.instances = [baseInstance()]
  const supabase = makeFakeSupabase(state)

  await handleAccountUpdate(supabase, WABA_ID, { quality_rating: 'GREEN' })

  assertEquals(state.pausedIds.length, 0)
  assertEquals(state.notifications.length, 0)
})

// Bloco 7 (Fase 2), achado de revisão (MEDIUM): os 2 testes abaixo cobrem os
// 2 branches que passaram a chamar logError -- antes, nenhum teste existente
// atravessava esses caminhos (os 3 acima sempre resolvem 1 unica instancia
// com quality_rating presente).
Deno.test('handleAccountUpdate - payload sem quality_rating/current_limit reconhecivel loga em platform_error_log e retorna sem lancar', async () => {
  const state = makeFakeState()
  state.instances = [baseInstance()]
  const supabase = makeFakeSupabase(state)

  await handleAccountUpdate(supabase, WABA_ID, { some_unknown_field: 'xyz' })

  assertEquals(state.pausedIds.length, 0)
  assertEquals(state.notifications.length, 0)
  assertEquals(state.errorLogs.length, 1)
  assertEquals(state.errorLogs[0].function_name, 'meta-whatsapp-webhook/account-update')
})

// Task C3 (blindagem Tech Provider, 2026-09-30): payload não reconhecido
// (potencial restrição/ban de conta) agora também alerta ativamente os
// platform_admins via notifications, além do log passivo já coberto pelo
// teste acima.
Deno.test('handleAccountUpdate - payload sem quality_rating/current_limit reconhecivel notifica cada platform_admin', async () => {
  const state = makeFakeState()
  state.instances = [baseInstance()]
  state.platformAdmins = [{ user_id: 'admin-1' }, { user_id: 'admin-2' }]
  state.profiles = [
    { id: 'admin-1', org_id: 'org-admin-1' },
    { id: 'admin-2', org_id: 'org-admin-2' },
  ]
  const supabase = makeFakeSupabase(state)

  await handleAccountUpdate(supabase, WABA_ID, { some_unknown_field: 'xyz' })

  assertEquals(state.notifications.length, 2)
  const orgIds = new Set(state.notifications.map((n) => n.org_id))
  assertEquals(orgIds, new Set(['org-admin-1', 'org-admin-2']))
  for (const notif of state.notifications) {
    // category precisa ser um valor aceito pelo CHECK de notifications.category
    // (migration 300: 'leads'/'campanhas'/'whatsapp'/'billing'/'sistema') --
    // achado real (2026-09-30): o valor original aqui violava essa constraint.
    assertEquals(notif.category, 'whatsapp')
    assertEquals(notif.metadata?.alert_type, 'account_restriction')
    assertEquals(notif.type, 'error')
    assertEquals(notif.link, '/admin/sistema')
  }
})

Deno.test('handleAccountUpdate - 2a notificacao de restricao pro mesmo admin em menos de 1h e deduplicada', async () => {
  // Achado do round de auditoria "Revise tudo" (2026-09-30): sem dedup, um
  // evento account_update não-reconhecível repetido pela Meta gerava 1
  // notificação nova por admin a cada chamada -- ruído real pro superadmin.
  const state = makeFakeState()
  state.instances = [baseInstance()]
  state.platformAdmins = [{ user_id: 'admin-1' }]
  state.profiles = [{ id: 'admin-1', org_id: 'org-admin-1' }]
  const supabase = makeFakeSupabase(state)

  await handleAccountUpdate(supabase, WABA_ID, { some_unknown_field: 'xyz' })
  assertEquals(state.notifications.length, 1)

  await handleAccountUpdate(supabase, WABA_ID, { some_unknown_field: 'xyz' })
  assertEquals(state.notifications.length, 1)
})

Deno.test('handleAccountUpdate - waba_id ambiguo (0 ou 2+ candidatas) loga em platform_error_log e retorna sem lancar', async () => {
  // Sem phone_number_id no payload e 2 instâncias na mesma WABA -- o fallback
  // por waba_id não consegue resolver uma única candidata (caso real esperado
  // de orgs com 2+ números na mesma WABA, documentado no comentário do handler).
  const state = makeFakeState()
  state.instances = [
    baseInstance(),
    { id: 'inst-red-2', org_id: ORG_ID, waba_id: WABA_ID, provider: 'meta_official' },
  ]
  const supabase = makeFakeSupabase(state)

  await handleAccountUpdate(supabase, WABA_ID, { quality_rating: 'RED' })

  assertEquals(state.pausedIds.length, 0)
  assertEquals(state.notifications.length, 0)
  assertEquals(state.errorLogs.length, 1)
  assertEquals(state.errorLogs[0].function_name, 'meta-whatsapp-webhook/account-update')
})

// Achado 3 (auditoria LOW, 2026-09-23): os 2 testes abaixo cobrem o rate
// limit novo adicionado a handleAccountUpdate -- confirma que (1) rate
// limit excedido pula UPDATE/notificações/pausa de campanha sem lançar, e
// (2) uma falha na própria RPC de rate limit é fail-open (não suprime uma
// reação de proteção real como pausar campanhas por qualidade RED).
Deno.test('handleAccountUpdate - rate limit excedido pula UPDATE/notificacoes/pausa de campanha', async () => {
  const state = makeFakeState()
  state.instances = [baseInstance()]
  state.campaigns = [
    { id: 'camp-direct-1', org_id: ORG_ID, whatsapp_instance_id: INSTANCE_ID, status: 'enviando' },
  ]
  state.rateLimitOk = false
  const supabase = makeFakeSupabase(state)

  await handleAccountUpdate(supabase, WABA_ID, { quality_rating: 'RED' })

  assertEquals(state.pausedIds.length, 0)
  assertEquals(state.notifications.length, 0)
  assertEquals(state.rateLimitCalls.length, 1)
  assertEquals(state.rateLimitCalls[0].p_instance_id, INSTANCE_ID)
  assertEquals(state.rateLimitCalls[0].p_kind, 'meta_account_update')
})

Deno.test('handleAccountUpdate - falha na RPC de rate limit e fail-open (continua processando RED normalmente)', async () => {
  const state = makeFakeState()
  state.instances = [baseInstance()]
  state.campaigns = [
    { id: 'camp-direct-1', org_id: ORG_ID, whatsapp_instance_id: INSTANCE_ID, status: 'enviando' },
  ]
  state.rateLimitError = { message: 'falha simulada de infra no rate limiter' }
  const supabase = makeFakeSupabase(state)

  await handleAccountUpdate(supabase, WABA_ID, { quality_rating: 'RED' })

  // Mesmo com a RPC de rate limit falhando, o RED continua pausando a
  // campanha e notificando -- fail-open, nunca suprime a proteção real.
  assertEquals(state.pausedIds, ['camp-direct-1'])
  assertEquals(state.notifications.length, 1)
})
