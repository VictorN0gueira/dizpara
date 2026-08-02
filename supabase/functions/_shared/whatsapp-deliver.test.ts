import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { deliverInteractive } from './whatsapp-deliver.ts'
import type { InteractiveMessage } from './interactive-types.ts'

const TARGET = { baseUrl: 'https://evo.test', apiKey: 'k' }
const INSTANCE = 'minhaInstancia'

const REPLY_MSG: InteractiveMessage = {
  v: 1, kind: 'reply', title: 'Confirma?',
  buttons: [{ kind: 'reply', label: 'Sim', id: 'opt_yes' }, { kind: 'reply', label: 'Não', id: 'opt_no' }],
}

function fakeFetch(responses: { status: number; body?: unknown }[]): typeof fetch {
  let call = 0
  return (async () => {
    const r = responses[Math.min(call, responses.length - 1)]
    call += 1
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {}), { status: r.status })
  }) as typeof fetch
}

Deno.test('deliverInteractive - sucesso: ok, não degradado', async () => {
  const fetchImpl = fakeFetch([{ status: 200, body: { key: {} } }])
  const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', REPLY_MSG, 'Corpo', 0, fetchImpl)
  // deliverInteractive sempre inclui `data` (o body da resposta da Evolution)
  // no caminho de sucesso — a asserção original esperava só {ok,degraded} e
  // nunca foi atualizada quando `data` foi adicionado ao retorno. Sem CI
  // rodando este teste, o drift passou despercebido (achado Fase 18).
  assertEquals(result, { ok: true, degraded: false, data: { key: {} } })
})

// Regressão do bug real de 2026-07-27: buildInteractivePayload nunca embutia
// o nome da instância no path (contrato documentado, nunca implementado) —
// toda mensagem interativa em produção ia pra `/message/sendButtons` sem
// instância, a Evolution rejeitava a rota, e o erro (não reconhecido por
// classifyWhatsAppError) virava `error_kind: 'unknown'` sem log nenhum. Este
// teste falha se esse path voltar a perder o segmento da instância.
Deno.test('deliverInteractive - URL do envio principal inclui o nome da instância', async () => {
  let capturedUrl = ''
  const fetchImpl = (async (url: string) => {
    capturedUrl = url
    return new Response(JSON.stringify({ key: {} }), { status: 200 })
  }) as unknown as typeof fetch
  await deliverInteractive(TARGET, INSTANCE, '5511999998888', REPLY_MSG, 'Corpo', 0, fetchImpl)
  assertEquals(capturedUrl, 'https://evo.test/message/sendButtons/minhaInstancia')
})

Deno.test('deliverInteractive - URL do fallback em texto TAMBÉM inclui o nome da instância', async () => {
  const urls: string[] = []
  const fetchImpl = (async (url: string) => {
    urls.push(url)
    if (urls.length === 1) return new Response('payload inválido', { status: 400 })
    return new Response(JSON.stringify({}), { status: 200 })
  }) as unknown as typeof fetch
  await deliverInteractive(TARGET, INSTANCE, '5511999998888', REPLY_MSG, 'Corpo', 0, fetchImpl)
  assertEquals(urls[1], 'https://evo.test/message/sendText/minhaInstancia')
})

Deno.test('deliverInteractive - 4xx: degrada e envia texto equivalente com sucesso', async () => {
  const fetchImpl = fakeFetch([
    { status: 400, body: 'payload inválido' },
    { status: 200, body: { key: {} } },
  ])
  const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', REPLY_MSG, 'Corpo', 0, fetchImpl)
  assertEquals(result.ok, true)
  assertEquals(result.degraded, true)
  assertEquals(result.degradedReason, 'payload inválido')
})

Deno.test('deliverInteractive - timeout (status 0): NÃO degrada, propaga o erro', async () => {
  const fetchImpl = (async () => { throw new Error('The operation was aborted due to timeout') }) as unknown as typeof fetch
  const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', REPLY_MSG, 'Corpo', 0, fetchImpl)
  assertEquals(result.ok, false)
  assertEquals(result.degraded, false)
  assertEquals(result.rawError, 'The operation was aborted due to timeout')
})

Deno.test('deliverInteractive - 5xx: NÃO degrada, propaga o erro', async () => {
  const fetchImpl = fakeFetch([{ status: 503, body: 'Service Unavailable' }])
  const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', REPLY_MSG, 'Corpo', 0, fetchImpl)
  assertEquals(result.ok, false)
  assertEquals(result.degraded, false)
  assertEquals(result.rawError, 'Service Unavailable')
})

Deno.test('deliverInteractive - 4xx e o fallback em texto TAMBÉM falha: reporta como falha normal, não degradado', async () => {
  const fetchImpl = fakeFetch([
    { status: 422, body: 'payload inválido' },
    { status: 500, body: 'erro no fallback' },
  ])
  const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', REPLY_MSG, 'Corpo', 0, fetchImpl)
  assertEquals(result.ok, false)
  assertEquals(result.degraded, false)
  assertEquals(result.rawError, 'erro no fallback')
})

Deno.test('deliverInteractive - degradação usa o texto de fallback correto (numerado)', async () => {
  let capturedBody: unknown = null
  let call = 0
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    call += 1
    if (call === 1) return new Response('erro', { status: 400 })
    capturedBody = JSON.parse(init?.body as string)
    return new Response(JSON.stringify({}), { status: 200 })
  }) as unknown as typeof fetch

  await deliverInteractive(TARGET, INSTANCE, '5511999998888', REPLY_MSG, 'Corpo', 0, fetchImpl)
  assertEquals(
    (capturedBody as { text: string }).text,
    '*Confirma?*\n\nCorpo\n\n1️⃣ Sim\n2️⃣ Não\n\nResponda com o número da opção.',
  )
})
