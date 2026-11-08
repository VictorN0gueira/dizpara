// Testes do guard da ação `send_webhook` das automações (`assertWebhookActionsAllowed`): a permissão vem ANTES de
// qualquer DNS, os destinos são deduplicados por host (a checagem pode resolver DNS) e há um teto de hosts
// distintos por requisição. Classificador injetado: nenhum teste faz rede.
//
// Rodar: deno test --allow-env --allow-read --allow-net _shared/api/routes/automations-webhook.test.ts

import { assertEquals, assertInstanceOf, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { assertWebhookActionsAllowed, MAX_WEBHOOK_HOSTS } from './automations.ts'
import type { HostClassifier } from '../webhook-target.ts'
import { ApiError } from '../types.ts'
import type { TriggerAction } from '../validators/automation-schema.ts'

const dono = { canExportLeads: true, scopes: new Set(['leads:read']) }

function webhook(url: string): TriggerAction {
  return { action_type: 'send_webhook', action_payload: { url } }
}

/** Classificador que conta as chamadas; `blocked` lista os hostnames que devolvem 'blocked'. */
function classificador(blocked: string[] = []) {
  const vistos: string[] = []
  const classify: HostClassifier = (url) => {
    const host = new URL(url).hostname
    vistos.push(host)
    return Promise.resolve(blocked.includes(host) ? 'blocked' : 'public')
  }
  return { classify, vistos }
}

Deno.test('o teto de destinos distintos por requisição é 10 (o texto da referência da API cita esse número)', () => {
  assertEquals(MAX_WEBHOOK_HOSTS, 10)
})

Deno.test('assertWebhookActionsAllowed: 50 ações para o MESMO domínio (caminho e caixa diferentes) fazem UMA consulta', async () => {
  const acoes = Array.from({ length: 50 }, (_, i) => webhook(`https://Exemplo.com.br/hook/${i}`))
  const c = classificador()
  await assertWebhookActionsAllowed(dono, acoes, c.classify)
  assertEquals(c.vistos, ['exemplo.com.br'])
})

Deno.test('assertWebhookActionsAllowed: 10 hosts distintos passam; 11 -> 400 SEM nenhuma consulta de DNS', async () => {
  const hosts = (n: number) => Array.from({ length: n }, (_, i) => webhook(`https://h${i}.exemplo.com.br/x`))

  const dentro = classificador()
  await assertWebhookActionsAllowed(dono, hosts(MAX_WEBHOOK_HOSTS), dentro.classify)
  assertEquals(dentro.vistos.length, MAX_WEBHOOK_HOSTS)

  const fora = classificador()
  const e = await assertRejects(() => assertWebhookActionsAllowed(dono, hosts(MAX_WEBHOOK_HOSTS + 1), fora.classify))
  assertInstanceOf(e, ApiError)
  assertEquals([e.status, e.code], [400, 'invalid_request'])
  assertEquals(e.details, { field: 'actions' })
  assertEquals(fora.vistos, [], 'o teto é conferido antes de qualquer consulta de DNS')
})

Deno.test('assertWebhookActionsAllowed: a permissão é conferida ANTES de qualquer DNS (token sem leads:read e dono sem exportar)', async () => {
  const semEscopo = classificador()
  const e1 = await assertRejects(() =>
    assertWebhookActionsAllowed({ canExportLeads: true, scopes: new Set(['automations:write']) }, [webhook('https://a.exemplo.com.br/x')], semEscopo.classify)
  )
  assertInstanceOf(e1, ApiError)
  assertEquals([e1.status, e1.code], [403, 'insufficient_scope'])
  assertEquals(semEscopo.vistos, [])

  const semPermissao = classificador()
  const e2 = await assertRejects(() =>
    assertWebhookActionsAllowed({ canExportLeads: false, scopes: new Set(['leads:read']) }, [webhook('https://a.exemplo.com.br/x')], semPermissao.classify)
  )
  assertInstanceOf(e2, ApiError)
  assertEquals([e2.status, e2.code], [403, 'forbidden'])
  assertEquals(semPermissao.vistos, [])
})

Deno.test('assertWebhookActionsAllowed: ação que não é send_webhook é ignorada (sem permissão de exportar e sem consulta)', async () => {
  const c = classificador()
  const sem: TriggerAction[] = [{ action_type: 'add_tag', action_payload: { tag: 'vip' } }]
  await assertWebhookActionsAllowed({ canExportLeads: false, scopes: new Set(['automations:write']) }, sem, c.classify)
  assertEquals(c.vistos, [])
})

Deno.test('assertWebhookActionsAllowed: mistura de público e interno -> o erro aponta o ÍNDICE da ação interna', async () => {
  const c = classificador(['127.0.0.1'])
  const e = await assertRejects(() =>
    assertWebhookActionsAllowed(dono, [webhook('http://8.8.8.8/a'), webhook('http://127.0.0.1/b')], c.classify)
  )
  assertInstanceOf(e, ApiError)
  assertEquals(e.details, { field: 'actions[1].action_payload.url' })
})

Deno.test('assertWebhookActionsAllowed: host repetido em índices diferentes -> o erro aponta a PRIMEIRA ocorrência', async () => {
  const c = classificador(['127.0.0.1'])
  const e = await assertRejects(() =>
    assertWebhookActionsAllowed(dono, [webhook('https://ok.exemplo.com.br/1'), webhook('http://127.0.0.1/a'), webhook('http://127.0.0.1/b')], c.classify)
  )
  assertInstanceOf(e, ApiError)
  assertEquals(e.details, { field: 'actions[1].action_payload.url' })
})

Deno.test('assertWebhookActionsAllowed: sem classificador injetado usa o real (IP interno literal é recusado, sem rede)', async () => {
  await assertRejects(() => assertWebhookActionsAllowed(dono, [webhook('http://10.0.0.5/hook')]), ApiError, 'privado, interno ou reservado')
  await assertWebhookActionsAllowed(dono, [webhook('http://8.8.8.8/hook')])
})

Deno.test('assertWebhookActionsAllowed: com vários destinos recusados, o erro aponta o de MENOR índice, mesmo que o de índice maior responda antes', async () => {
  const lentoDepois: HostClassifier = async (url) => {
    if (new URL(url).hostname === 'lento.interno') await new Promise((resolve) => setTimeout(resolve, 30))
    return 'blocked'
  }
  const e = await assertRejects(() =>
    assertWebhookActionsAllowed(dono, [webhook('http://lento.interno/a'), webhook('http://rapido.interno/b')], lentoDepois)
  )
  assertInstanceOf(e, ApiError)
  assertEquals(e.details, { field: 'actions[0].action_payload.url' })
})

Deno.test('assertWebhookActionsAllowed: a permissão vence o teto (11 hosts e dono sem exportar -> 403, não 400)', async () => {
  const c = classificador()
  const acoes = Array.from({ length: MAX_WEBHOOK_HOSTS + 1 }, (_, i) => webhook(`https://h${i}.exemplo.com.br/x`))
  const e = await assertRejects(() => assertWebhookActionsAllowed({ canExportLeads: false, scopes: new Set(['leads:read']) }, acoes, c.classify))
  assertInstanceOf(e, ApiError)
  assertEquals([e.status, e.code], [403, 'forbidden'])
  assertEquals(c.vistos, [])
})
