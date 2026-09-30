// Bloco 8, Task 8 (WhatsApp oficial): cobertura de disableExcessOfficialAutomations
// e disableExcessWhatsappInstances -- as duas funções novas que fecham o lado
// "downgrade com recurso já existente acima do limite" que os triggers de
// banco não cobrem (eles só bloqueiam CRIAR recurso novo).
//
// Migration 535 (2026-09-30): removeu o sub-limite por TIPO de conexão
// (antes só 'meta_official' entrava nessa contagem/desconexão) -- agora
// disableExcessWhatsappInstances desconecta pelo TOTAL, qualquer provider,
// sem distinção. Os testes abaixo foram reescritos pra refletir isso.

import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { disableExcessOfficialAutomations, disableExcessWhatsappInstances } from './plan-limits.ts'

// Fake supabase com dispatch genérico por tabela (mesmo padrão de
// meta-whatsapp-webhook/account-update.test.ts): cada `.eq()`/`.in()`
// acumula um filtro, `.order()` guarda coluna+direção, e o resultado só é
// computado no `.then()` (o builder real do supabase-js também é
// "thenable"). `.update()` não filtra nada sozinho -- só registra o patch e
// os ids (vindos do `.in('id', [...])` encadeado) em `state.updates`, pra
// podermos afirmar exatamente quais linhas cada função tentou mutar, sem
// precisar de um mock por tabela.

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

// deno-lint-ignore no-explicit-any
function applyOrder(rows: Record<string, any>[], col: string | null, ascending: boolean): Record<string, any>[] {
  if (!col) return rows
  const sorted = [...rows].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0))
  return ascending ? sorted : sorted.reverse()
}

interface FakeState {
  // deno-lint-ignore no-explicit-any
  tables: Record<string, Record<string, any>[]>
  // deno-lint-ignore no-explicit-any
  updates: { table: string; ids: string[]; patch: Record<string, any> }[]
}

function makeFakeState(): FakeState {
  return { tables: { whatsapp_instances: [], triggers: [], flow_automations: [] }, updates: [] }
}

// deno-lint-ignore no-explicit-any
function makeFakeSupabase(state: FakeState): any {
  return {
    from(table: string) {
      const filters: Filters = {}
      // deno-lint-ignore no-explicit-any
      let updatePatch: Record<string, any> | null = null
      let orderCol: string | null = null
      let orderAscending = true

      const resolve = () => {
        if (updatePatch) {
          const ids: string[] = filters.id?.in ?? []
          state.updates.push({ table, ids, patch: updatePatch })
          return { error: null }
        }
        const rows = state.tables[table]
        if (!rows) throw new Error(`tabela inesperada no fakeSupabase: ${table}`)
        const matches = rows.filter((r) => matchesFilters(r, filters))
        return { data: applyOrder(matches, orderCol, orderAscending), error: null }
      }

      // deno-lint-ignore no-explicit-any
      const builder: any = {
        select() { return builder },
        eq(col: string, val: unknown) { filters[col] = val; return builder },
        in(col: string, vals: unknown[]) { filters[col] = { in: vals }; return builder },
        order(col: string, opts?: { ascending?: boolean }) { orderCol = col; orderAscending = opts?.ascending ?? true; return builder },
        update(patch: Record<string, unknown>) { updatePatch = patch; return builder },
        // deno-lint-ignore no-explicit-any
        then(onFulfilled: any, onRejected: any) {
          return Promise.resolve(resolve()).then(onFulfilled, onRejected)
        },
      }
      return builder
    },
  }
}

function disabledIds(state: FakeState, table: string): string[] {
  return state.updates.filter((u) => u.table === table).flatMap((u) => u.ids)
}

function patchFor(state: FakeState, table: string): Record<string, unknown> | undefined {
  return state.updates.find((u) => u.table === table)?.patch
}

const ORG_ID = 'org-1'
const OFFICIAL_INSTANCE_ID = 'inst-official-1'
const EVOLUTION_INSTANCE_ID = 'inst-evo-1'

function officialInstance() {
  return { id: OFFICIAL_INSTANCE_ID, org_id: ORG_ID, provider: 'meta_official', status: 'connected', created_at: '2026-01-01T00:00:00Z' }
}

// ── disableExcessOfficialAutomations ────────────────────────────────────────

Deno.test('disableExcessOfficialAutomations - desativa so triggers/flows que usam instancia oficial, mantem intactos os que nao usam', async () => {
  const state = makeFakeState()
  state.tables.whatsapp_instances = [
    { id: OFFICIAL_INSTANCE_ID, org_id: ORG_ID, provider: 'meta_official' },
    { id: EVOLUTION_INSTANCE_ID, org_id: ORG_ID, provider: 'evolution' },
  ]
  state.tables.triggers = [
    { id: 'trig-official', org_id: ORG_ID, enabled: true, created_at: 't1', action_type: 'send_whatsapp', action_payload: { instance_id: OFFICIAL_INSTANCE_ID } },
    { id: 'trig-evolution', org_id: ORG_ID, enabled: true, created_at: 't2', action_type: 'send_whatsapp', action_payload: { instance_id: EVOLUTION_INSTANCE_ID } },
    { id: 'trig-sem-acao-whatsapp', org_id: ORG_ID, enabled: true, created_at: 't3', actions: [] },
  ]
  state.tables.flow_automations = [
    { id: 'flow-official', org_id: ORG_ID, enabled: true, created_at: 't1', nodes: [{ data: { payload: { instance_id: OFFICIAL_INSTANCE_ID } } }] },
    { id: 'flow-evolution', org_id: ORG_ID, enabled: true, created_at: 't2', nodes: [{ data: { payload: { instance_id: EVOLUTION_INSTANCE_ID } } }] },
  ]
  const supabase = makeFakeSupabase(state)

  // basico = limite 0 -- qualquer automacao oficial ativa ja excede.
  await disableExcessOfficialAutomations(supabase, ORG_ID, 'basico')

  assertEquals(disabledIds(state, 'triggers'), ['trig-official'])
  assertEquals(disabledIds(state, 'flow_automations'), ['flow-official'])
  assertEquals(patchFor(state, 'triggers'), { enabled: false })
  assertEquals(patchFor(state, 'flow_automations'), { enabled: false })
})

Deno.test('disableExcessOfficialAutomations - desativa os mais recentes primeiro quando excede o limite', async () => {
  const state = makeFakeState()
  state.tables.whatsapp_instances = [officialInstance()]
  state.tables.triggers = [
    { id: 'trig-1-antigo', org_id: ORG_ID, enabled: true, created_at: '2026-01-01T00:00:00Z', action_type: 'send_whatsapp', action_payload: { instance_id: OFFICIAL_INSTANCE_ID } },
    { id: 'trig-2-meio', org_id: ORG_ID, enabled: true, created_at: '2026-02-01T00:00:00Z', action_type: 'send_whatsapp', action_payload: { instance_id: OFFICIAL_INSTANCE_ID } },
    { id: 'trig-3-recente', org_id: ORG_ID, enabled: true, created_at: '2026-03-01T00:00:00Z', action_type: 'send_whatsapp', action_payload: { instance_id: OFFICIAL_INSTANCE_ID } },
  ]
  const supabase = makeFakeSupabase(state)

  // inicial = limite 2 -- 3 triggers oficiais ativos, excede em 1: só o mais
  // recente (trig-3-recente) deve ser desativado.
  await disableExcessOfficialAutomations(supabase, ORG_ID, 'inicial')

  assertEquals(disabledIds(state, 'triggers'), ['trig-3-recente'])
})

Deno.test('disableExcessOfficialAutomations - nao toca em nada quando nao excede o limite', async () => {
  const state = makeFakeState()
  state.tables.whatsapp_instances = [officialInstance()]
  state.tables.triggers = [
    { id: 'trig-1', org_id: ORG_ID, enabled: true, created_at: 't1', action_type: 'send_whatsapp', action_payload: { instance_id: OFFICIAL_INSTANCE_ID } },
    { id: 'trig-2', org_id: ORG_ID, enabled: true, created_at: 't2', action_type: 'send_whatsapp', action_payload: { instance_id: OFFICIAL_INSTANCE_ID } },
  ]
  state.tables.flow_automations = [
    { id: 'flow-1', org_id: ORG_ID, enabled: true, created_at: 't1', nodes: [{ data: { payload: { instance_id: OFFICIAL_INSTANCE_ID } } }] },
  ]
  const supabase = makeFakeSupabase(state)

  // inicial = limite 2 -- 2 triggers e 1 flow oficiais, nenhum excede.
  await disableExcessOfficialAutomations(supabase, ORG_ID, 'inicial')

  assertEquals(state.updates.length, 0)
})

// ── disableExcessWhatsappInstances ──────────────────────────────────────────

Deno.test('disableExcessWhatsappInstances - desconecta as mais recentes primeiro, ignorando provider (nao distingue nativa/oficial desde a migration 535)', async () => {
  const state = makeFakeState()
  state.tables.whatsapp_instances = [
    { id: 'inst-1-antiga', org_id: ORG_ID, provider: 'meta_official', status: 'connected', created_at: '2026-01-01T00:00:00Z' },
    { id: 'inst-2-meio', org_id: ORG_ID, provider: 'evolution', status: 'connected', created_at: '2026-02-01T00:00:00Z' },
    { id: 'inst-3-recente', org_id: ORG_ID, provider: 'meta_official', status: 'connected', created_at: '2026-03-01T00:00:00Z' },
    { id: 'inst-4-desconectada', org_id: ORG_ID, provider: 'evolution', status: 'disconnected', created_at: '2026-04-01T00:00:00Z' },
  ]
  const supabase = makeFakeSupabase(state)

  // inicial = limite total 2 -- 3 conexoes CONECTADAS (qualquer provider),
  // excede em 1: só a mais recente (inst-3-recente, oficial) desconecta,
  // mesmo com inst-2-meio sendo nativa -- a ordem é só por created_at, nunca
  // por tipo.
  await disableExcessWhatsappInstances(supabase, ORG_ID, 'inicial')

  assertEquals(disabledIds(state, 'whatsapp_instances'), ['inst-3-recente'])
  assertEquals(patchFor(state, 'whatsapp_instances'), { status: 'disconnected', webhook_registered: false })
})

Deno.test('disableExcessWhatsappInstances - nao desconecta nada quando nao excede o limite total', async () => {
  const state = makeFakeState()
  state.tables.whatsapp_instances = [
    officialInstance(),
    { id: EVOLUTION_INSTANCE_ID, org_id: ORG_ID, provider: 'evolution', status: 'connected', created_at: '2026-01-01T00:00:00Z' },
  ]
  const supabase = makeFakeSupabase(state)

  // inicial = limite total 2 -- 1 oficial + 1 nativa conectadas, nao excede
  // (essa combinação 1+1 já funcionava antes; o que mudou é que 2 oficiais
  // ou 2 nativas também caberiam aqui agora).
  await disableExcessWhatsappInstances(supabase, ORG_ID, 'inicial')

  assertEquals(state.updates.length, 0)
})

// ── Achado LOW (2026-09-23): fallback de plano desconhecido consistente ────
// entre as 3 funções de downgrade deste arquivo. disableExcessFlows sempre
// usou `?? 1` (fallback conservador); as duas funções novas de WhatsApp
// oficial tinham `?? 0`, que desativaria/desconectaria TUDO que for oficial
// pra um `newPlan` não mapeado (nunca deveria acontecer nos callers reais,
// mas nenhum teste travava isso). Estes dois testes fixam o `?? 1`.

Deno.test('disableExcessOfficialAutomations - plano desconhecido usa fallback conservador (?? 1), nao desativa tudo', async () => {
  const state = makeFakeState()
  state.tables.whatsapp_instances = [officialInstance()]
  state.tables.triggers = [
    { id: 'trig-1-antigo', org_id: ORG_ID, enabled: true, created_at: '2026-01-01T00:00:00Z', action_type: 'send_whatsapp', action_payload: { instance_id: OFFICIAL_INSTANCE_ID } },
    { id: 'trig-2-recente', org_id: ORG_ID, enabled: true, created_at: '2026-02-01T00:00:00Z', action_type: 'send_whatsapp', action_payload: { instance_id: OFFICIAL_INSTANCE_ID } },
  ]
  const supabase = makeFakeSupabase(state)

  // 'plano-inexistente' nao esta em OFFICIAL_AUTOMATION_LIMITS -- com o
  // fallback antigo (?? 0) os 2 triggers seriam desativados; com `?? 1`
  // (fallback correto) só o mais recente excede o limite de 1.
  await disableExcessOfficialAutomations(supabase, ORG_ID, 'plano-inexistente')

  assertEquals(disabledIds(state, 'triggers'), ['trig-2-recente'])
})

Deno.test('disableExcessWhatsappInstances - plano desconhecido usa fallback conservador (?? 1), mantem 1 conexao', async () => {
  const state = makeFakeState()
  state.tables.whatsapp_instances = [officialInstance()]
  const supabase = makeFakeSupabase(state)

  // Com o fallback antigo (?? 0) esta única conexão conectada seria
  // desconectada; com `?? 1` (fallback correto) ela fica, igual a um plano
  // 'inicial' de verdade.
  await disableExcessWhatsappInstances(supabase, ORG_ID, 'plano-inexistente')

  assertEquals(state.updates.length, 0)
})
