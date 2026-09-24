import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import {
  parseGrantedWabaIds,
  isDebugTokenValid,
  validateWabaOwnership,
  shouldCallRegister,
  resolveIsOnBizApp,
  pickCoexistencePhoneNumber,
  resolveCoexistencePhoneNumberId,
  findDuplicateCandidate,
  classifyDuplicateInstance,
  triggerInitialSync,
  triggerSingleSync,
  type DuplicateInstanceCandidate,
} from './coexistence.ts'

// Mesmo padrão de stub de _shared/whatsapp/meta.test.ts -- substitui
// globalThis.fetch temporariamente e restaura no finally.
function stubFetch(status: number, body: string) {
  const original = globalThis.fetch
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async () => new Response(body, { status })) as any
  return () => { globalThis.fetch = original }
}

function stubFetchThrows(message: string) {
  const original = globalThis.fetch
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async () => { throw new Error(message) }) as any
  return () => { globalThis.fetch = original }
}

// ---------------------------------------------------------------------------
// parseGrantedWabaIds / isDebugTokenValid
// ---------------------------------------------------------------------------

Deno.test('parseGrantedWabaIds - extrai target_ids do escopo whatsapp_business_management', () => {
  const json = {
    data: {
      granular_scopes: [
        { scope: 'whatsapp_business_management', target_ids: ['111', '222'] },
        { scope: 'whatsapp_business_messaging', target_ids: ['333'] },
      ],
    },
  }
  assertEquals(parseGrantedWabaIds(json), ['111', '222'])
})

Deno.test('parseGrantedWabaIds - shape inesperado nunca lança, retorna vazio', () => {
  assertEquals(parseGrantedWabaIds(null), [])
  assertEquals(parseGrantedWabaIds({}), [])
  assertEquals(parseGrantedWabaIds({ data: {} }), [])
  assertEquals(parseGrantedWabaIds({ data: { granular_scopes: 'nao-e-array' } }), [])
})

Deno.test('isDebugTokenValid - is_valid ausente nao bloqueia sozinho', () => {
  assertEquals(isDebugTokenValid({ data: {} }), true)
  assertEquals(isDebugTokenValid({ data: { is_valid: true } }), true)
})

Deno.test('isDebugTokenValid - is_valid=false bloqueia', () => {
  assertEquals(isDebugTokenValid({ data: { is_valid: false } }), false)
})

// ---------------------------------------------------------------------------
// validateWabaOwnership -- caso 1 do Step 7: debug_token rejeita waba_id
// fora do escopo concedido.
// ---------------------------------------------------------------------------

Deno.test('validateWabaOwnership - rejeita waba_id fora do escopo concedido ao token', async () => {
  const restore = stubFetch(200, JSON.stringify({
    data: { is_valid: true, granular_scopes: [{ scope: 'whatsapp_business_management', target_ids: ['999999'] }] },
  }))
  try {
    const result = await validateWabaOwnership('https://graph.example', 'tok', 'app|secret', '123456')
    assertEquals(result.ok, false)
    assertEquals(result.reason, 'waba_not_granted')
  } finally {
    restore()
  }
})

Deno.test('validateWabaOwnership - aceita waba_id presente no escopo concedido', async () => {
  const restore = stubFetch(200, JSON.stringify({
    data: { is_valid: true, granular_scopes: [{ scope: 'whatsapp_business_management', target_ids: ['123456'] }] },
  }))
  try {
    const result = await validateWabaOwnership('https://graph.example', 'tok', 'app|secret', '123456')
    assertEquals(result.ok, true)
  } finally {
    restore()
  }
})

Deno.test('validateWabaOwnership - token invalido (is_valid=false) rejeita', async () => {
  const restore = stubFetch(200, JSON.stringify({ data: { is_valid: false } }))
  try {
    const result = await validateWabaOwnership('https://graph.example', 'tok', 'app|secret', '123456')
    assertEquals(result.ok, false)
    assertEquals(result.reason, 'invalid_token')
  } finally {
    restore()
  }
})

Deno.test('validateWabaOwnership - resposta HTTP nao-ok rejeita com http_error', async () => {
  const restore = stubFetch(500, 'erro interno')
  try {
    const result = await validateWabaOwnership('https://graph.example', 'tok', 'app|secret', '123456')
    assertEquals(result.ok, false)
    assertEquals(result.reason, 'http_error')
  } finally {
    restore()
  }
})

Deno.test('validateWabaOwnership - erro de rede rejeita com fetch_failed', async () => {
  const restore = stubFetchThrows('network down')
  try {
    const result = await validateWabaOwnership('https://graph.example', 'tok', 'app|secret', '123456')
    assertEquals(result.ok, false)
    assertEquals(result.reason, 'fetch_failed')
  } finally {
    restore()
  }
})

// ---------------------------------------------------------------------------
// shouldCallRegister / resolveIsOnBizApp -- casos 2 e 3 do Step 7:
// isOnBizApp=true pula /register, isOnBizApp=false registra normalmente.
// ---------------------------------------------------------------------------

Deno.test('shouldCallRegister - isOnBizApp=true pula o /register', () => {
  assertEquals(shouldCallRegister(true), false)
})

Deno.test('shouldCallRegister - isOnBizApp=false registra normalmente', () => {
  assertEquals(shouldCallRegister(false), true)
})

Deno.test('shouldCallRegister - null (fail-safe, nao deveria chegar aqui na pratica) ainda registra', () => {
  assertEquals(shouldCallRegister(null), true)
})

Deno.test('resolveIsOnBizApp - consulta a Meta e resolve true com platform_type', async () => {
  const restore = stubFetch(200, JSON.stringify({ is_on_biz_app: true, platform_type: 'SMB_APP' }))
  try {
    const result = await resolveIsOnBizApp('https://graph.example', '55511', 'tok')
    assertEquals(result.isOnBizApp, true)
    assertEquals(result.platformType, 'SMB_APP')
  } finally {
    restore()
  }
})

Deno.test('resolveIsOnBizApp - consulta a Meta e resolve false (Cloud API pura)', async () => {
  const restore = stubFetch(200, JSON.stringify({ is_on_biz_app: false, platform_type: 'CLOUD_API' }))
  try {
    const result = await resolveIsOnBizApp('https://graph.example', '55511', 'tok')
    assertEquals(result.isOnBizApp, false)
    assertEquals(result.platformType, 'CLOUD_API')
  } finally {
    restore()
  }
})

Deno.test('resolveIsOnBizApp - falha HTTP assume false (fail-safe, nunca deixa o numero sem registrar por engano)', async () => {
  const restore = stubFetch(500, 'erro')
  try {
    const result = await resolveIsOnBizApp('https://graph.example', '55511', 'tok')
    assertEquals(result.isOnBizApp, false)
    assertEquals(result.platformType, null)
  } finally {
    restore()
  }
})

Deno.test('resolveIsOnBizApp - erro de rede assume false (fail-safe)', async () => {
  const restore = stubFetchThrows('network down')
  try {
    const result = await resolveIsOnBizApp('https://graph.example', '55511', 'tok')
    assertEquals(result.isOnBizApp, false)
    assertEquals(result.platformType, null)
  } finally {
    restore()
  }
})

// ---------------------------------------------------------------------------
// pickCoexistencePhoneNumber / resolveCoexistencePhoneNumberId -- Task 3,
// Step 3: resolver phone_number_id do lado do backend quando o frontend só
// manda waba_id (fluxo de coexistência).
// ---------------------------------------------------------------------------

Deno.test('pickCoexistencePhoneNumber - único número da WABA é escolhido direto', () => {
  assertEquals(pickCoexistencePhoneNumber([{ id: '111', status: 'CONNECTED' }]), '111')
})

Deno.test('pickCoexistencePhoneNumber - múltiplos números: prefere o primeiro CONNECTED', () => {
  const numbers = [{ id: '111', status: 'DISCONNECTED' }, { id: '222', status: 'CONNECTED' }, { id: '333', status: 'CONNECTED' }]
  assertEquals(pickCoexistencePhoneNumber(numbers), '222')
})

Deno.test('pickCoexistencePhoneNumber - múltiplos números sem nenhum CONNECTED: usa o primeiro', () => {
  const numbers = [{ id: '111', status: 'DISCONNECTED' }, { id: '222', status: 'FLAGGED' }]
  assertEquals(pickCoexistencePhoneNumber(numbers), '111')
})

Deno.test('pickCoexistencePhoneNumber - lista vazia retorna null', () => {
  assertEquals(pickCoexistencePhoneNumber([]), null)
})

Deno.test('resolveCoexistencePhoneNumberId - resolve o único número da WABA', async () => {
  const restore = stubFetch(200, JSON.stringify({ data: [{ id: '555511', status: 'CONNECTED' }] }))
  try {
    const result = await resolveCoexistencePhoneNumberId('https://graph.example', '999', 'tok')
    assertEquals(result.ok, true)
    assertEquals(result.phoneNumberId, '555511')
  } finally {
    restore()
  }
})

Deno.test('resolveCoexistencePhoneNumberId - WABA sem número retorna reason no_numbers', async () => {
  const restore = stubFetch(200, JSON.stringify({ data: [] }))
  try {
    const result = await resolveCoexistencePhoneNumberId('https://graph.example', '999', 'tok')
    assertEquals(result.ok, false)
    assertEquals(result.reason, 'no_numbers')
  } finally {
    restore()
  }
})

Deno.test('resolveCoexistencePhoneNumberId - id resolvido não-numérico retorna reason invalid_id', async () => {
  const restore = stubFetch(200, JSON.stringify({ data: [{ id: 'nao-numerico', status: 'CONNECTED' }] }))
  try {
    const result = await resolveCoexistencePhoneNumberId('https://graph.example', '999', 'tok')
    assertEquals(result.ok, false)
    assertEquals(result.reason, 'invalid_id')
  } finally {
    restore()
  }
})

Deno.test('resolveCoexistencePhoneNumberId - resposta HTTP nao-ok retorna reason http_error', async () => {
  const restore = stubFetch(500, 'erro interno')
  try {
    const result = await resolveCoexistencePhoneNumberId('https://graph.example', '999', 'tok')
    assertEquals(result.ok, false)
    assertEquals(result.reason, 'http_error')
  } finally {
    restore()
  }
})

Deno.test('resolveCoexistencePhoneNumberId - erro de rede retorna reason fetch_failed', async () => {
  const restore = stubFetchThrows('network down')
  try {
    const result = await resolveCoexistencePhoneNumberId('https://graph.example', '999', 'tok')
    assertEquals(result.ok, false)
    assertEquals(result.reason, 'fetch_failed')
  } finally {
    restore()
  }
})

// ---------------------------------------------------------------------------
// findDuplicateCandidate / classifyDuplicateInstance -- casos 4 e 5 do
// Step 7: reconexão do mesmo phone_number_id/org NÃO é duplicata; duplicata
// real (Evolution, mesma org) retorna a mensagem certa.
// ---------------------------------------------------------------------------

const ORG_ID = 'org-1'
const OTHER_ORG_ID = 'org-2'
const TARGET_PHONE = '+55 81 98734-8633'
// mesma fingerprint de TARGET_PHONE (DDD 81 + ultimos 8 digitos 87348633)
const TARGET_FP = '8187348633'

function candidate(overrides: Partial<DuplicateInstanceCandidate>): DuplicateInstanceCandidate {
  return {
    id: 'cand-1',
    org_id: ORG_ID,
    provider: 'meta_official',
    phone_number: null,
    display_phone_number: TARGET_PHONE,
    ...overrides,
  }
}

Deno.test('findDuplicateCandidate - reconexao do mesmo phone_number_id/org (excludeId = proprio id) nao e duplicata', () => {
  const selfInstance = candidate({ id: 'self-1', org_id: ORG_ID, provider: 'meta_official' })
  const dup = findDuplicateCandidate([selfInstance], TARGET_FP, 'self-1')
  assertEquals(dup, undefined)
})

Deno.test('findDuplicateCandidate - duplicata real (outro id) e encontrada', () => {
  const other = candidate({ id: 'other-1', org_id: ORG_ID, provider: 'evolution', phone_number: '5581987348633', display_phone_number: null })
  const dup = findDuplicateCandidate([other], TARGET_FP, 'self-1')
  assertEquals(dup?.id, 'other-1')
})

Deno.test('findDuplicateCandidate - candidato com fingerprint diferente nao e encontrado', () => {
  const other = candidate({ id: 'other-2', org_id: ORG_ID, phone_number: '5511900000000', display_phone_number: null })
  const dup = findDuplicateCandidate([other], TARGET_FP, undefined)
  assertEquals(dup, undefined)
})

Deno.test('classifyDuplicateInstance - Evolution na mesma org: mensagem pede pra desconectar em Conexoes', () => {
  const dup = candidate({ id: 'other-1', org_id: ORG_ID, provider: 'evolution' })
  const { message } = classifyDuplicateInstance(dup, TARGET_PHONE, ORG_ID)
  assertEquals(message.includes('WhatsApp Web (Evolution)'), true)
  assertEquals(message.includes('nesta organização'), true)
  assertEquals(message.includes('Desconecte-o'), true)
})

Deno.test('classifyDuplicateInstance - Evolution em outra org: nao pede pra desconectar (nao e dado da propria org)', () => {
  const dup = candidate({ id: 'other-1', org_id: OTHER_ORG_ID, provider: 'evolution' })
  const { message } = classifyDuplicateInstance(dup, TARGET_PHONE, ORG_ID)
  assertEquals(message.includes('WhatsApp Web (Evolution)'), true)
  assertEquals(message.includes('outra organização'), true)
  assertEquals(message.includes('Desconecte-o'), false)
})

Deno.test('classifyDuplicateInstance - meta_official em outra org: mensagem generica de outra organizacao', () => {
  const dup = candidate({ id: 'other-1', org_id: OTHER_ORG_ID, provider: 'meta_official' })
  const { message } = classifyDuplicateInstance(dup, TARGET_PHONE, ORG_ID)
  assertEquals(message, `O número ${TARGET_PHONE} já está conectado em outra organização da plataforma.`)
})

// Achado ao vivo em 2026-09-23: antes deste fix, este mesmo caso (mesma org,
// não Evolution) caía no `else` genérico e dizia "outra organização" mesmo
// sendo a própria org do usuário -- normalmente uma instância Meta órfã cujo
// número foi apagado direto no WhatsApp Manager, nunca revalidada localmente.
Deno.test('classifyDuplicateInstance - meta_official na MESMA org: pede pra desconectar em Conexoes, nao fala "outra organizacao"', () => {
  const dup = candidate({ id: 'stale-1', org_id: ORG_ID, provider: 'meta_official' })
  const { message } = classifyDuplicateInstance(dup, TARGET_PHONE, ORG_ID)
  assertEquals(
    message,
    `O número ${TARGET_PHONE} já aparece conectado (API oficial da Meta) nesta organização, mas a conexão pode estar desatualizada. Desconecte a instância antiga em Conexões antes de reconectar.`,
  )
})

// ---------------------------------------------------------------------------
// triggerSingleSync / triggerInitialSync -- Task 5, Step 1: disparo dos 2
// syncs iniciais (smb_app_state_sync=contatos, history=mensagens).
// ---------------------------------------------------------------------------

interface FakeSyncLogRow {
  instance_id: string
  org_id: string
  sync_type: string
  phase: number
  status: string
  error_message?: string
}

interface FakeSyncLogState {
  inserted: FakeSyncLogRow[]
  updated: FakeSyncLogRow[]
}

function makeFakeSyncLogState(): FakeSyncLogState {
  return { inserted: [], updated: [] }
}

// Fake supabase mínimo, só pra tabela whatsapp_history_sync_log -- mesmo
// padrão "builder thenable" de handle-echo.test.ts/account-update.test.ts.
// deno-lint-ignore no-explicit-any
function makeFakeSupabaseForSync(state: FakeSyncLogState): any {
  return {
    from(table: string) {
      if (table !== 'whatsapp_history_sync_log') {
        throw new Error(`tabela inesperada no fakeSupabase: ${table}`)
      }
      let mode: 'insert' | 'update' = 'insert'
      // deno-lint-ignore no-explicit-any
      let row: Record<string, any> = {}
      const filters: Record<string, unknown> = {}
      // deno-lint-ignore no-explicit-any
      const builder: any = {
        insert(r: Record<string, unknown>) { mode = 'insert'; row = r; return builder },
        update(r: Record<string, unknown>) { mode = 'update'; row = r; return builder },
        eq(col: string, val: unknown) { filters[col] = val; return builder },
        // deno-lint-ignore no-explicit-any
        then(onFulfilled: any, onRejected: any) {
          const result = mode === 'insert'
            ? (state.inserted.push(row as FakeSyncLogRow), { error: null })
            : (state.updated.push({ ...filters, ...row } as FakeSyncLogRow), { error: null })
          return Promise.resolve(result).then(onFulfilled, onRejected)
        },
      }
      return builder
    },
  }
}

// Stub de fetch que decide status/corpo por sync_type -- necessário porque os
// 2 disparos vão pro mesmo endpoint (POST /{phone_number_id}/smb_app_data),
// só o `sync_type` no corpo da requisição distingue um do outro.
function stubFetchBySyncType(behavior: (syncType: string) => { status: number; body: string }) {
  const original = globalThis.fetch
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as { sync_type?: string }
    const { status, body } = behavior(parsed.sync_type ?? '')
    return new Response(body, { status })
    // deno-lint-ignore no-explicit-any
  }) as any
  return () => { globalThis.fetch = original }
}

Deno.test('triggerInitialSync - dispara os 2 syncs com sucesso', async () => {
  const state = makeFakeSyncLogState()
  const supabase = makeFakeSupabaseForSync(state)
  const restore = stubFetchBySyncType(() => ({ status: 200, body: '{}' }))
  try {
    const results = await triggerInitialSync(supabase, 'https://graph.example', 'inst-1', 'org-1', '55511', 'tok')
    assertEquals(results, [
      { syncType: 'smb_app_state_sync', ok: true },
      { syncType: 'history', ok: true },
    ])
    assertEquals(state.inserted.length, 2)
    assertEquals(state.inserted.map((r) => r.sync_type), ['smb_app_state_sync', 'history'])
    assertEquals(state.inserted.every((r) => r.status === 'in_progress'), true)
    assertEquals(state.updated.length, 0) // nenhuma falha -- nunca marca failed
  } finally {
    restore()
  }
})

Deno.test('triggerInitialSync - falha de um sync (HTTP nao-ok) marca status=failed com error_message, sem impedir o outro', async () => {
  const state = makeFakeSyncLogState()
  const supabase = makeFakeSupabaseForSync(state)
  const restore = stubFetchBySyncType((syncType) =>
    syncType === 'history'
      ? { status: 500, body: 'erro interno da Meta' }
      : { status: 200, body: '{}' },
  )
  try {
    const results = await triggerInitialSync(supabase, 'https://graph.example', 'inst-1', 'org-1', '55511', 'tok')
    assertEquals(results, [
      { syncType: 'smb_app_state_sync', ok: true },
      { syncType: 'history', ok: false },
    ])
    // smb_app_state_sync teve sucesso -- nunca marcado como failed.
    assertEquals(state.updated.length, 1)
    assertEquals(state.updated[0].sync_type, 'history')
    assertEquals(state.updated[0].status, 'failed')
    assertEquals(state.updated[0].error_message, 'erro interno da Meta')
  } finally {
    restore()
  }
})

Deno.test('triggerSingleSync - erro de rede tambem marca status=failed com error_message', async () => {
  const state = makeFakeSyncLogState()
  const supabase = makeFakeSupabaseForSync(state)
  const original = globalThis.fetch
  // deno-lint-ignore no-explicit-any
  globalThis.fetch = (async () => { throw new Error('network down') }) as any
  try {
    const result = await triggerSingleSync(supabase, 'https://graph.example', 'inst-1', 'org-1', '55511', 'tok', 'history')
    assertEquals(result, { syncType: 'history', ok: false })
    assertEquals(state.updated.length, 1)
    assertEquals(state.updated[0].status, 'failed')
    assertEquals(state.updated[0].error_message, 'network down')
  } finally {
    globalThis.fetch = original
  }
})
