import { assertEquals, assertNotEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { handleHistorySync } from './handle-history-sync.ts'

// Fake supabase com dispatch por tabela -- mesmo padrão de
// handle-echo.test.ts/handle-contact-sync.test.ts (o builder é "thenable",
// imitando o supabase-js real). handleHistorySync toca 3 tabelas: `leads`
// (via findLead), `whatsapp_messages` (insert das mensagens de histórico) e
// `whatsapp_history_sync_log` (update no caso de erro, upsert no progresso).

interface Filters {
  // deno-lint-ignore no-explicit-any
  [key: string]: any
}

// deno-lint-ignore no-explicit-any
function matchesFilters(row: Record<string, any>, filters: Filters): boolean {
  for (const [key, val] of Object.entries(filters)) {
    if (val && typeof val === 'object' && 'in' in val) {
      if (!val.in.some((v: unknown) => v === row[key])) return false
    } else if (row[key] !== val) {
      return false
    }
  }
  return true
}

interface FakeLead {
  id: string
  org_id: string
  phone_digits: string
  unsubscribed_whatsapp?: boolean
  created_at?: string
}

interface FakeSyncLogRow {
  instance_id: string
  org_id: string
  sync_type: string
  phase: number
  status: string
  progress?: number
  chunk_order?: number | null
  error_message?: string | null
  completed_at?: string | null
}

interface FakeState {
  leads: FakeLead[]
  // deno-lint-ignore no-explicit-any
  insertedMessages: Record<string, any>[]
  syncLogRows: FakeSyncLogRow[]
  // quando definido, todo INSERT em whatsapp_messages retorna este erro --
  // usado pra simular reentrega de webhook (unique violation) sem precisar
  // reimplementar a lógica real de índice único no fake.
  forcedInsertError: { message: string } | null
}

function makeFakeState(): FakeState {
  return { leads: [], insertedMessages: [], syncLogRows: [], forcedInsertError: null }
}

// deno-lint-ignore no-explicit-any
function makeFakeSupabase(state: FakeState): any {
  return {
    from(table: string) {
      const filters: Filters = {}
      // deno-lint-ignore no-explicit-any
      let insertRow: Record<string, any> | null = null
      // deno-lint-ignore no-explicit-any
      let updateRow: Record<string, any> | null = null
      // deno-lint-ignore no-explicit-any
      let upsertRow: Record<string, any> | null = null
      let isMaybeSingle = false
      let mode: 'select' | 'insert' | 'update' | 'upsert' = 'select'

      const resolve = () => {
        if (table === 'leads') {
          const matches = state.leads.filter((l) => matchesFilters(l, filters))
          return isMaybeSingle ? { data: matches[0] ?? null, error: null } : { data: matches, error: null }
        }
        if (table === 'whatsapp_messages' && mode === 'insert') {
          if (state.forcedInsertError) return { error: state.forcedInsertError }
          state.insertedMessages.push(insertRow ?? {})
          return { error: null }
        }
        if (table === 'whatsapp_history_sync_log') {
          if (mode === 'update') {
            state.syncLogRows = state.syncLogRows.map((r) =>
              matchesFilters(r, filters) ? { ...r, ...updateRow } : r
            )
            return { error: null }
          }
          if (mode === 'upsert') {
            const idx = state.syncLogRows.findIndex((r) =>
              r.instance_id === upsertRow!.instance_id &&
              r.sync_type === upsertRow!.sync_type &&
              r.phase === upsertRow!.phase
            )
            if (idx >= 0) {
              state.syncLogRows[idx] = { ...state.syncLogRows[idx], ...upsertRow } as FakeSyncLogRow
            } else {
              state.syncLogRows.push(upsertRow as FakeSyncLogRow)
            }
            return { error: null }
          }
        }
        throw new Error(`tabela/modo inesperado no fakeSupabase: ${table}/${mode}`)
      }

      // deno-lint-ignore no-explicit-any
      const builder: any = {
        select() { mode = 'select'; return builder },
        eq(col: string, val: unknown) { filters[col] = val; return builder },
        in(col: string, vals: unknown[]) { filters[col] = { in: vals }; return builder },
        order() { return builder },
        limit() { return builder },
        maybeSingle() { isMaybeSingle = true; return builder },
        insert(row: Record<string, unknown>) { mode = 'insert'; insertRow = row; return builder },
        update(row: Record<string, unknown>) { mode = 'update'; updateRow = row; return builder },
        // deno-lint-ignore no-explicit-any
        upsert(row: Record<string, unknown>, _opts?: any) { mode = 'upsert'; upsertRow = row; return builder },
        // deno-lint-ignore no-explicit-any
        then(onFulfilled: any, onRejected: any) {
          return Promise.resolve(resolve()).then(onFulfilled, onRejected)
        },
      }
      return builder
    },
  }
}

const ORG_ID = 'org-1'
const INSTANCE_ID = 'inst-1'
const LEAD_ID = 'lead-1'
const CONTACT_PHONE = '5581999999999' // já em E.164 sem "+"
const BUSINESS_PHONE = '5581888888888'

function leadWithPhone(phoneDigits: string): FakeLead {
  return { id: LEAD_ID, org_id: ORG_ID, phone_digits: phoneDigits, unsubscribed_whatsapp: false, created_at: '2026-01-01' }
}

Deno.test('handleHistorySync - formato aninhado: thread casando lead grava inbound/outbound corretos (via from_me)', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone(CONTACT_PHONE)]
  const supabase = makeFakeSupabase(state)

  await handleHistorySync(supabase, INSTANCE_ID, ORG_ID, {
    metadata: { display_phone_number: BUSINESS_PHONE, phone_number_id: 'pnid-1' },
    history: [
      {
        metadata: { phase: 0, progress: 50 },
        threads: [
          {
            id: CONTACT_PHONE,
            messages: [
              { id: 'wamid.h1', from: CONTACT_PHONE, to: BUSINESS_PHONE, timestamp: '1700000000', text: { body: 'oi' }, history_context: { from_me: false } },
              { id: 'wamid.h2', from: BUSINESS_PHONE, to: CONTACT_PHONE, timestamp: '1700000100', text: { body: 'oi de volta' }, history_context: { from_me: true } },
            ],
          },
        ],
      },
    ],
  })

  assertEquals(state.insertedMessages.length, 2)
  const [inbound, outbound] = state.insertedMessages
  assertEquals(inbound.direction, 'inbound')
  assertEquals(inbound.body, 'oi')
  assertEquals(inbound.lead_id, LEAD_ID)
  assertEquals(inbound.phone, CONTACT_PHONE)
  assertEquals(outbound.direction, 'outbound')
  assertEquals(outbound.body, 'oi de volta')

  // progresso 50% -- ainda in_progress, sem completed_at
  assertEquals(state.syncLogRows.length, 1)
  assertEquals(state.syncLogRows[0].status, 'in_progress')
  assertEquals(state.syncLogRows[0].progress, 50)
  assertEquals(state.syncLogRows[0].completed_at, null)
})

Deno.test('handleHistorySync - formato aninhado: direção via comparação com display_phone_number quando from_me ausente', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone(CONTACT_PHONE)]
  const supabase = makeFakeSupabase(state)

  await handleHistorySync(supabase, INSTANCE_ID, ORG_ID, {
    metadata: { display_phone_number: BUSINESS_PHONE },
    history: [
      {
        metadata: { phase: 0 },
        threads: [
          {
            id: CONTACT_PHONE,
            // sem history_context -- fallback pra comparação com o número do negócio
            messages: [{ id: 'wamid.h3', from: BUSINESS_PHONE, to: CONTACT_PHONE, timestamp: '1700000200', text: { body: 'sem from_me' } }],
          },
        ],
      },
    ],
  })

  assertEquals(state.insertedMessages.length, 1)
  assertEquals(state.insertedMessages[0].direction, 'outbound')
})

Deno.test('handleHistorySync - formato achatado (value.messages[]) grava inbound/outbound corretos', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone(CONTACT_PHONE)]
  const supabase = makeFakeSupabase(state)

  await handleHistorySync(supabase, INSTANCE_ID, ORG_ID, {
    metadata: { display_phone_number: BUSINESS_PHONE },
    messages: [
      { id: 'wamid.f1', from: CONTACT_PHONE, to: BUSINESS_PHONE, timestamp: '1700000300', text: { body: 'oi flat' }, history_context: { from_me: false } },
      { id: 'wamid.f2', from: BUSINESS_PHONE, to: CONTACT_PHONE, timestamp: '1700000400', text: { body: 'resposta flat' }, history_context: { from_me: true } },
    ],
  })

  assertEquals(state.insertedMessages.length, 2)
  assertEquals(state.insertedMessages[0].direction, 'inbound')
  assertEquals(state.insertedMessages[0].body, 'oi flat')
  assertEquals(state.insertedMessages[1].direction, 'outbound')
  assertEquals(state.insertedMessages[1].body, 'resposta flat')
  // formato achatado não traz bloco de fase -- não deveria mexer no log de sync
  assertEquals(state.syncLogRows.length, 0)
})

// Bug real (Bloco 5, Task 3, mesma classe do bug corrigido em
// handle-contact-sync.ts na Task 2): o formato achatado processava e gravava
// as mensagens, mas nunca marcava whatsapp_history_sync_log como concluído
// -- a linha 'in_progress' gravada por triggerSingleSync antes da chamada de
// rede (coexistence.ts:350-360) ficava travada pra sempre. Sem sinal de
// fase/chunk neste formato, qualquer entrega válida (mesmo com
// messages=[], sem nenhuma mensagem nova) é tratada como o sync inteiro
// concluído.
Deno.test('handleHistorySync - formato achatado marca whatsapp_history_sync_log como completed', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone(CONTACT_PHONE)]
  state.syncLogRows = [{
    instance_id: INSTANCE_ID, org_id: ORG_ID, sync_type: 'history', phase: 0, status: 'in_progress',
  }]
  const supabase = makeFakeSupabase(state)

  await handleHistorySync(supabase, INSTANCE_ID, ORG_ID, {
    metadata: { display_phone_number: BUSINESS_PHONE },
    messages: [], // formato achatado, sem nenhuma mensagem processável, ainda assim é uma entrega válida
  })

  assertEquals(state.syncLogRows.length, 1)
  assertEquals(state.syncLogRows[0].status, 'completed')
})

Deno.test('handleHistorySync - mídia grava placeholder, nunca tenta baixar', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone(CONTACT_PHONE)]
  const supabase = makeFakeSupabase(state)

  await handleHistorySync(supabase, INSTANCE_ID, ORG_ID, {
    metadata: { display_phone_number: BUSINESS_PHONE },
    messages: [
      { id: 'wamid.media-1', from: CONTACT_PHONE, to: BUSINESS_PHONE, timestamp: '1700000500', type: 'image' },
    ],
  })

  assertEquals(state.insertedMessages.length, 1)
  assertEquals(state.insertedMessages[0].body, '[image do histórico -- mídia não disponível]')
})

Deno.test('handleHistorySync - sent_at retroativo preservado (nao usa now())', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone(CONTACT_PHONE)]
  const supabase = makeFakeSupabase(state)

  const originalTimestamp = '1600000000' // bem no passado -- 2020
  await handleHistorySync(supabase, INSTANCE_ID, ORG_ID, {
    metadata: { display_phone_number: BUSINESS_PHONE },
    messages: [
      { id: 'wamid.retro-1', from: CONTACT_PHONE, to: BUSINESS_PHONE, timestamp: originalTimestamp, text: { body: 'mensagem antiga' } },
    ],
  })

  assertEquals(state.insertedMessages.length, 1)
  const expectedSentAt = new Date(Number(originalTimestamp) * 1000).toISOString()
  assertEquals(state.insertedMessages[0].sent_at, expectedSentAt)
  // confirma que NÃO é próximo de agora (garante que o caminho testado é o
  // retroativo, não o fallback defensivo de new Date())
  const sentAtMs = new Date(state.insertedMessages[0].sent_at).getTime()
  assertNotEquals(Math.abs(Date.now() - sentAtMs) < 1000, true)
})

Deno.test('handleHistorySync - bloco com errors marca whatsapp_history_sync_log como failed', async () => {
  const state = makeFakeState()
  state.syncLogRows = [{
    instance_id: INSTANCE_ID, org_id: ORG_ID, sync_type: 'history', phase: 1, status: 'in_progress',
  }]
  const supabase = makeFakeSupabase(state)

  await handleHistorySync(supabase, INSTANCE_ID, ORG_ID, {
    metadata: { display_phone_number: BUSINESS_PHONE },
    history: [
      { phase: 1, errors: [{ code: 100, message: 'algo deu errado do lado da Meta' }] },
    ],
  })

  // bloco com erro não tem threads -- nenhuma mensagem deveria ser gravada
  assertEquals(state.insertedMessages.length, 0)
  assertEquals(state.syncLogRows.length, 1)
  assertEquals(state.syncLogRows[0].status, 'failed')
  assertEquals(state.syncLogRows[0].error_message?.includes('algo deu errado'), true)
})

Deno.test('handleHistorySync - progresso 100% marca whatsapp_history_sync_log como completed', async () => {
  const state = makeFakeState()
  const supabase = makeFakeSupabase(state)

  await handleHistorySync(supabase, INSTANCE_ID, ORG_ID, {
    metadata: { display_phone_number: BUSINESS_PHONE },
    history: [
      { metadata: { phase: 0, progress: 100, chunk_order: 5 }, threads: [] },
    ],
  })

  assertEquals(state.syncLogRows.length, 1)
  const row = state.syncLogRows[0]
  assertEquals(row.status, 'completed')
  assertEquals(row.progress, 100)
  assertEquals(row.chunk_order, 5)
  assertNotEquals(row.completed_at, null)
})

// Bug real confirmado ao vivo em 2026-09-30 (instância meta-1303584199506876,
// org DizPara Admin): o payload REAL da Meta aninha phase/chunk_order/progress
// dentro de `history[].metadata`, não direto no bloco -- a suposição anterior
// (testada acima só com phase/progress direto no bloco, nunca confirmada ao
// vivo) fazia `block?.phase !== undefined` ser SEMPRE falso contra o payload
// real, então o upsert de progresso nunca rodava: 3 fases chegaram da Meta
// (0/1/2, mensagens gravadas com sucesso -- 15 linhas em whatsapp_messages),
// e mesmo assim a UI ficou travada em "Sincronizando... 0%" indefinidamente,
// sem nenhum erro no log. Payload abaixo é uma amostra real, reduzida.
Deno.test('handleHistorySync - payload real da Meta (phase/chunk_order/progress aninhados em metadata) atualiza o progresso', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone('5511919351515')]
  const supabase = makeFakeSupabase(state)

  await handleHistorySync(supabase, INSTANCE_ID, ORG_ID, {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: '558184451243', phone_number_id: '1303584199506876' },
    history: [
      {
        metadata: { phase: 0, chunk_order: 1, progress: 100 },
        threads: [
          {
            id: '5511919351515',
            context: { wa_id: '5511919351515' },
            messages: [
              { from: '5511919351515', id: 'wamid.real-1', timestamp: '1790627652', type: 'text', text: { body: 'oi' } },
            ],
          },
        ],
      },
    ],
  })

  assertEquals(state.syncLogRows.length, 1)
  assertEquals(state.syncLogRows[0].phase, 0)
  assertEquals(state.syncLogRows[0].status, 'completed')
  assertEquals(state.syncLogRows[0].progress, 100)
  assertEquals(state.syncLogRows[0].chunk_order, 1)
  assertNotEquals(state.syncLogRows[0].completed_at, null)
})

Deno.test('handleHistorySync - mensagem sem lead correspondente e descartada sem erro', async () => {
  const state = makeFakeState()
  state.leads = [] // nenhum lead cadastrado com esse telefone
  const supabase = makeFakeSupabase(state)

  await handleHistorySync(supabase, INSTANCE_ID, ORG_ID, {
    metadata: { display_phone_number: BUSINESS_PHONE },
    messages: [
      { id: 'wamid.nolead-1', from: CONTACT_PHONE, to: BUSINESS_PHONE, timestamp: '1700000600', text: { body: 'sem lead' } },
    ],
  })

  assertEquals(state.insertedMessages.length, 0)
})

Deno.test('handleHistorySync - reentrega (duplicate key em external_id) nao gera erro', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone(CONTACT_PHONE)]
  state.forcedInsertError = { message: 'duplicate key value violates unique constraint "whatsapp_messages_org_external_id_uniq"' }
  const supabase = makeFakeSupabase(state)

  // Não deve lançar exceção -- handleHistorySync trata duplicate key como
  // reentrega/reprocessamento de chunk esperado (mesmo padrão de
  // handle-echo.ts/handle-contact-sync.ts).
  await handleHistorySync(supabase, INSTANCE_ID, ORG_ID, {
    metadata: { display_phone_number: BUSINESS_PHONE },
    messages: [
      { id: 'wamid.dup-1', from: CONTACT_PHONE, to: BUSINESS_PHONE, timestamp: '1700000700', text: { body: 'reentrega' } },
    ],
  })

  assertEquals(state.insertedMessages.length, 0)
})

Deno.test('handleHistorySync - value/history/messages ausentes: nao lanca, nao grava', async () => {
  const state = makeFakeState()
  const supabase = makeFakeSupabase(state)

  await handleHistorySync(supabase, INSTANCE_ID, ORG_ID, undefined)
  await handleHistorySync(supabase, INSTANCE_ID, ORG_ID, {})

  assertEquals(state.insertedMessages.length, 0)
  assertEquals(state.syncLogRows.length, 0)
})

Deno.test('handleHistorySync - mensagem sem `id` reconhecivel: nao grava, nao erra', async () => {
  const state = makeFakeState()
  state.leads = [leadWithPhone(CONTACT_PHONE)]
  const supabase = makeFakeSupabase(state)

  await handleHistorySync(supabase, INSTANCE_ID, ORG_ID, {
    metadata: { display_phone_number: BUSINESS_PHONE },
    messages: [
      { from: CONTACT_PHONE, to: BUSINESS_PHONE, timestamp: '1700000800', text: { body: 'sem id' } },
    ],
  })

  assertEquals(state.insertedMessages.length, 0)
})
