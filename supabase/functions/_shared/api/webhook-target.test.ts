// Testes do guard de destino de webhook no CADASTRO (a mesma regra que o despacho aplica).
// Classificador injetado nos casos que dependeriam de DNS; IP literal usa o classificador real
// (não faz rede: o IP literal se decide sem resolver nada).
//
// Rodar: deno test --allow-env --allow-read --allow-net _shared/api/webhook-target.test.ts

import { assertEquals, assertInstanceOf, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { assertUrlResolvesPublic, type HostClassifier } from './webhook-target.ts'
import { ApiError } from './types.ts'

const MENSAGEM_PADRAO =
  'O endereço do webhook resolve para um IP privado, interno ou reservado: use um domínio público acessível pela internet.'

const sempre = (classe: Awaited<ReturnType<HostClassifier>>): HostClassifier => () => Promise.resolve(classe)

Deno.test('assertUrlResolvesPublic: classe "blocked" -> 400 invalid_request com a mensagem de sempre dos webhooks', async () => {
  const e = await assertRejects(() => assertUrlResolvesPublic('https://exemplo.com.br/hook', { classify: sempre('blocked') }))
  assertInstanceOf(e, ApiError)
  assertEquals([e.status, e.code, e.message], [400, 'invalid_request', MENSAGEM_PADRAO])
})

Deno.test('assertUrlResolvesPublic: subject e field personalizados vão para a mensagem e para details.field', async () => {
  const e = await assertRejects(() =>
    assertUrlResolvesPublic('https://exemplo.com.br/hook', {
      classify: sempre('blocked'),
      subject: 'A URL da ação send_webhook',
      field: 'actions',
    })
  )
  assertInstanceOf(e, ApiError)
  assertEquals(e.message, 'A URL da ação send_webhook resolve para um IP privado, interno ou reservado: use um domínio público acessível pela internet.')
  assertEquals(e.details, { field: 'actions' })
})

Deno.test('assertUrlResolvesPublic: sem field informado, details fica ausente (igual ao comportamento antigo de webhooks.ts)', async () => {
  const e = await assertRejects(() => assertUrlResolvesPublic('https://exemplo.com.br/hook', { classify: sempre('blocked') }))
  assertInstanceOf(e, ApiError)
  assertEquals(e.details, undefined)
})

Deno.test('assertUrlResolvesPublic: "public" passa', async () => {
  await assertUrlResolvesPublic('https://exemplo.com.br/hook', { classify: sempre('public') })
})

Deno.test('assertUrlResolvesPublic: "unresolved" passa (o DNS pode ser configurado depois; o despacho confere a cada entrega)', async () => {
  await assertUrlResolvesPublic('https://ainda-sem-dns.exemplo.com.br/hook', { classify: sempre('unresolved') })
})

Deno.test('assertUrlResolvesPublic: classificador real recusa endereço interno literal e aceita IP público literal (sem rede)', async () => {
  for (const url of ['http://127.0.0.1/hook', 'http://localhost/hook', 'http://kong:8000/hook', 'http://10.0.0.5/hook', 'http://169.254.169.254/x']) {
    await assertRejects(() => assertUrlResolvesPublic(url), ApiError, 'IP privado', url)
  }
  await assertUrlResolvesPublic('http://8.8.8.8/hook')
})
