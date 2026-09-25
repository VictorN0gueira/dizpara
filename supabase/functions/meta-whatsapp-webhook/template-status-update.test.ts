import { assertEquals, assertNotEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { handleTemplateStatusUpdate } from './template-status-update.ts'

// Fake supabase com dispatch por tabela -- mesmo padrão de
// account-update.test.ts. Importante pra este teste especificamente: o fake
// reproduz a mútua exclusividade real de data/error do postgrest-js
// (PostgrestBuilder.processResponse, confirmado por leitura do código-fonte
// em node_modules/.pnpm/@supabase+postgrest-js@*/.../PostgrestBuilder.ts) --
// quando `updatePatch` está setado (ou seja, é a chamada de .update()) e a
// falha é simulada, o retorno é SEMPRE `data: null` junto com `error`, mesmo
// que `.select()` esteja encadeado depois do `.update()`. É isso que expõe o
// bug HIGH original: a primeira versão do handler tentava reaproveitar o
// retorno do UPDATE que falhou pra resolver a instância/org, o que nunca
// funciona de verdade contra um cliente Postgrest real.

interface Filters {
  // deno-lint-ignore no-explicit-any
  [key: string]: any
}

// deno-lint-ignore no-explicit-any
function matchesFilters(row: Record<string, any>, filters: Filters): boolean {
  for (const [key, val] of Object.entries(filters)) {
    if (row[key] !== val) return false
  }
  return true
}

interface FakeState {
  templates: { id: string; meta_template_id: string; instance_id: string | null }[]
  instances: { id: string; org_id: string }[]
  // Bloco 6a (Fase 3), Task 7: handleTemplateStatusUpdate agora chama
  // resumeCampaignsWaitingForTemplate (_shared/campaign-template-resume.ts)
  // após um UPDATE bem-sucedido -- vazio por padrão em todo teste deste
  // arquivo (o comportamento de retomada em si é coberto por
  // campaign-template-resume.test.ts), só precisa existir pra não quebrar
  // com "tabela inesperada".
  // deno-lint-ignore no-explicit-any
  campaigns: Record<string, any>[]
  updateShouldFail: boolean
  failMessage: string
  // deno-lint-ignore no-explicit-any
  updatedPatches: Record<string, any>[]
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
    templates: [],
    instances: [],
    campaigns: [],
    updateShouldFail: false,
    failMessage: 'erro simulado',
    updatedPatches: [],
    errorLogs: [],
    rateLimitOk: true,
    rateLimitError: null,
    rateLimitCalls: [],
  }
}

// deno-lint-ignore no-explicit-any
function makeFakeSupabase(state: FakeState): any {
  return {
    // Achado 3: handleTemplateStatusUpdate agora chama check_webhook_rate_limit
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
        if (table === 'whatsapp_templates') {
          if (updatePatch) {
            state.updatedPatches.push(updatePatch)
            if (state.updateShouldFail) {
              // Mútua exclusividade real do postgrest-js: error preenchido
              // implica data null, mesmo com .select() encadeado no UPDATE.
              return { data: null, error: { message: state.failMessage } }
            }
            return { data: null, error: null }
          }
          const matches = state.templates.filter((t) => matchesFilters(t, filters))
          return isMaybeSingle ? { data: matches[0] ?? null, error: null } : { data: matches, error: null }
        }
        if (table === 'whatsapp_instances') {
          const matches = state.instances.filter((i) => matchesFilters(i, filters))
          return isMaybeSingle ? { data: matches[0] ?? null, error: null } : { data: matches, error: null }
        }
        if (table === 'platform_error_log') {
          state.errorLogs.push(insertRow ?? {})
          return { error: null }
        }
        if (table === 'campaigns') {
          // Sempre vazio nestes testes -- ver comentário em FakeState.campaigns.
          const matches = state.campaigns.filter((c) => matchesFilters(c, filters))
          return { data: matches, error: null }
        }
        throw new Error(`tabela inesperada no fakeSupabase: ${table}`)
      }

      // deno-lint-ignore no-explicit-any
      const builder: any = {
        select() { return builder },
        eq(col: string, val: unknown) { filters[col] = val; return builder },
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

const META_TEMPLATE_ID = 12345
const INSTANCE_ID = 'inst-1'
const ORG_ID = 'org-1'

Deno.test('handleTemplateStatusUpdate - sucesso (status mapeado) nao loga erro', async () => {
  const state = makeFakeState()
  state.templates = [{ id: 'tpl-1', meta_template_id: String(META_TEMPLATE_ID), instance_id: INSTANCE_ID }]
  const supabase = makeFakeSupabase(state)

  await handleTemplateStatusUpdate(supabase, { message_template_id: META_TEMPLATE_ID, event: 'APPROVED' })

  assertEquals(state.errorLogs.length, 0)
  assertEquals(state.updatedPatches.length, 1)
  assertEquals(state.updatedPatches[0].status, 'approved')
})

Deno.test('handleTemplateStatusUpdate - event nao mapeado retorna cedo sem logar', async () => {
  const state = makeFakeState()
  const supabase = makeFakeSupabase(state)

  await handleTemplateStatusUpdate(supabase, { message_template_id: META_TEMPLATE_ID, event: 'ALGUM_EVENTO_DESCONHECIDO' })

  assertEquals(state.errorLogs.length, 0)
  assertEquals(state.updatedPatches.length, 0)
})

// Este é o teste que teria pego o bug HIGH: a versão antiga tentava resolver
// org_id a partir do retorno do próprio UPDATE que falhou -- sempre null no
// postgrest-js real. Com o fix (SELECT separado por meta_template_id), a
// instância/org são resolvidas corretamente mesmo com o UPDATE tendo falhado.
Deno.test('handleTemplateStatusUpdate - erro no UPDATE com instancia resolvivel loga org_id correto e mensagem real (nao "[object Object]")', async () => {
  const state = makeFakeState()
  state.templates = [{ id: 'tpl-1', meta_template_id: String(META_TEMPLATE_ID), instance_id: INSTANCE_ID }]
  state.instances = [{ id: INSTANCE_ID, org_id: ORG_ID }]
  state.updateShouldFail = true
  state.failMessage = 'falha real simulada do postgres'
  const supabase = makeFakeSupabase(state)

  await handleTemplateStatusUpdate(supabase, { message_template_id: META_TEMPLATE_ID, event: 'APPROVED' })

  assertEquals(state.errorLogs.length, 1)
  assertEquals(state.errorLogs[0].org_id, ORG_ID)
  assertEquals(state.errorLogs[0].error_message, 'falha real simulada do postgres')
  assertNotEquals(state.errorLogs[0].error_message, '[object Object]')
})

Deno.test('handleTemplateStatusUpdate - erro no UPDATE sem instancia resolvivel loga mesmo assim com org_id null', async () => {
  const state = makeFakeState()
  // Nenhum template com esse meta_template_id -- instance_id não resolve.
  state.updateShouldFail = true
  const supabase = makeFakeSupabase(state)

  await handleTemplateStatusUpdate(supabase, { message_template_id: META_TEMPLATE_ID, event: 'REJECTED' })

  assertEquals(state.errorLogs.length, 1)
  assertEquals(state.errorLogs[0].org_id, null)
})

// Achado 3 (auditoria LOW, 2026-09-23): os 3 testes abaixo cobrem o rate
// limit novo adicionado a handleTemplateStatusUpdate.
Deno.test('handleTemplateStatusUpdate - rate limit excedido pula o UPDATE sem lancar', async () => {
  const state = makeFakeState()
  state.templates = [{ id: 'tpl-1', meta_template_id: String(META_TEMPLATE_ID), instance_id: INSTANCE_ID }]
  state.rateLimitOk = false
  const supabase = makeFakeSupabase(state)

  await handleTemplateStatusUpdate(supabase, { message_template_id: META_TEMPLATE_ID, event: 'APPROVED' })

  assertEquals(state.updatedPatches.length, 0)
  assertEquals(state.errorLogs.length, 0)
  assertEquals(state.rateLimitCalls.length, 1)
  assertEquals(state.rateLimitCalls[0].p_instance_id, INSTANCE_ID)
  assertEquals(state.rateLimitCalls[0].p_kind, 'meta_template_status')
})

Deno.test('handleTemplateStatusUpdate - falha na RPC de rate limit e fail-open (UPDATE continua acontecendo)', async () => {
  const state = makeFakeState()
  state.templates = [{ id: 'tpl-1', meta_template_id: String(META_TEMPLATE_ID), instance_id: INSTANCE_ID }]
  state.rateLimitError = { message: 'falha simulada de infra no rate limiter' }
  const supabase = makeFakeSupabase(state)

  await handleTemplateStatusUpdate(supabase, { message_template_id: META_TEMPLATE_ID, event: 'APPROVED' })

  // Mesmo com a RPC de rate limit falhando, a atualização real de status
  // continua acontecendo -- fail-open, nunca suprime uma atualização real.
  assertEquals(state.updatedPatches.length, 1)
  assertEquals(state.updatedPatches[0].status, 'approved')
})

Deno.test('handleTemplateStatusUpdate - sem instancia resolvivel nao chama rate limit (nada pra escopar) e segue com o UPDATE', async () => {
  const state = makeFakeState()
  // Nenhum template com esse meta_template_id -- instance_id não resolve,
  // então não há UUID válido pra passar como p_instance_id.
  const supabase = makeFakeSupabase(state)

  await handleTemplateStatusUpdate(supabase, { message_template_id: META_TEMPLATE_ID, event: 'APPROVED' })

  assertEquals(state.rateLimitCalls.length, 0)
  assertEquals(state.updatedPatches.length, 1)
})

// Fase 3 (Bloco 4a): os 3 testes abaixo cobrem rejection_recommendation
// (traduzida via translateRejectionReason, Bloco 2a) e a limpeza de
// appeal_requested_at.
Deno.test('handleTemplateStatusUpdate - status rejected grava rejection_recommendation traduzida', async () => {
  const state = makeFakeState()
  state.templates = [{ id: 'tpl-1', meta_template_id: String(META_TEMPLATE_ID), instance_id: INSTANCE_ID }]
  const supabase = makeFakeSupabase(state)

  await handleTemplateStatusUpdate(supabase, { message_template_id: META_TEMPLATE_ID, event: 'REJECTED', reason: 'SCAM' })

  assertEquals(state.updatedPatches.length, 1)
  assertEquals(state.updatedPatches[0].status, 'rejected')
  assertEquals(state.updatedPatches[0].rejection_reason, 'SCAM')
  assertEquals(state.updatedPatches[0].rejection_recommendation, 'Evite linguagem que pareça phishing/golpe (urgência excessiva, pedido de dados sensíveis, links suspeitos).')
})

Deno.test('handleTemplateStatusUpdate - status muda de rejected pra approved zera appeal_requested_at', async () => {
  const state = makeFakeState()
  state.templates = [{ id: 'tpl-1', meta_template_id: String(META_TEMPLATE_ID), instance_id: INSTANCE_ID }]
  const supabase = makeFakeSupabase(state)

  await handleTemplateStatusUpdate(supabase, { message_template_id: META_TEMPLATE_ID, event: 'APPROVED' })

  assertEquals(state.updatedPatches.length, 1)
  assertEquals(state.updatedPatches[0].status, 'approved')
  assertEquals(state.updatedPatches[0].appeal_requested_at, null)
  assertEquals(state.updatedPatches[0].rejection_recommendation, null)
})

Deno.test('handleTemplateStatusUpdate - status continua rejected nao mexe em appeal_requested_at', async () => {
  const state = makeFakeState()
  state.templates = [{ id: 'tpl-1', meta_template_id: String(META_TEMPLATE_ID), instance_id: INSTANCE_ID }]
  const supabase = makeFakeSupabase(state)

  await handleTemplateStatusUpdate(supabase, { message_template_id: META_TEMPLATE_ID, event: 'REJECTED', reason: 'NONE' })

  assertEquals(state.updatedPatches.length, 1)
  // `undefined` -- supabase-js OMITE esse campo do JSON enviado de verdade
  // (JSON.stringify descarta chaves com valor undefined na serialização real
  // do postgrest-js), nunca sobrescrevendo um appeal_requested_at já setado
  // por uma contestação em andamento. Neste fake (que captura o objeto JS
  // cru, sem passar por JSON.stringify) a chave ainda existe no objeto --
  // o que importa é o VALOR ser `undefined`, não a ausência da chave.
  assertEquals(state.updatedPatches[0].appeal_requested_at, undefined)
})
