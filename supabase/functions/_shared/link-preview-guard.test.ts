// Testes do guard da pré-visualização de link: a Evolution busca a URL que está no TEXTO (provado ao vivo, 2026-11-08),
// então a pré-visualização só fica ligada quando toda URL do texto é pública. Resolvedor simulado: nenhum teste faz rede.
//
// Rodar: deno test --allow-env --allow-read _shared/link-preview-guard.test.ts

import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { extractUrls, linkPreviewAllowed } from './link-preview-guard.ts'
import type { DnsResolver } from './api/url-guard.ts'

const dnsPara = (tabela: Record<string, string[]>): DnsResolver => (host, tipo) =>
  Promise.resolve(tipo === 'A' ? (tabela[host] ?? []) : [])

const DNS = dnsPara({
  'exemplo.com.br': ['93.184.216.34'],
  'outro.com.br': ['93.184.216.35'],
  'interno.cliente.com': ['10.0.0.5'],
})
const PROIBIDO: DnsResolver = () => {
  throw new Error('não deveria consultar DNS')
}

Deno.test('extractUrls - acha http, https e www, tira a pontuação colada e repetidas', () => {
  assertEquals(extractUrls('Veja https://exemplo.com.br/a, e também www.outro.com.br. Ou https://exemplo.com.br/a!'), [
    'https://exemplo.com.br/a',
    'https://www.outro.com.br',
  ])
  assertEquals(extractUrls('(http://exemplo.com.br/x?a=1&b=2)'), ['http://exemplo.com.br/x?a=1&b=2'])
  assertEquals(extractUrls('sem link nenhum, só contato@exemplo.com.br'), [])
  assertEquals(extractUrls(''), [])
})

Deno.test('linkPreviewAllowed - texto sem URL liga a pré-visualização sem consultar DNS', async () => {
  assertEquals(await linkPreviewAllowed('Olá, tudo bem?', PROIBIDO), true)
  assertEquals(await linkPreviewAllowed('', PROIBIDO), true)
  assertEquals(await linkPreviewAllowed(undefined as unknown as string, PROIBIDO), true)
})

Deno.test('linkPreviewAllowed - URL pública liga; qualquer URL não pública desliga', async () => {
  assertEquals(await linkPreviewAllowed('Confira https://exemplo.com.br/promo', DNS), true)
  assertEquals(await linkPreviewAllowed('Confira www.exemplo.com.br', dnsPara({ 'www.exemplo.com.br': ['93.184.216.34'] })), true)
  for (const texto of [
    'veja http://kong:8000/x',
    'veja http://169.254.169.254/latest/meta-data/',
    'veja https://interno.cliente.com/x',
    'veja http://10.0.0.5:8080',
    'veja https://sem-dns.cliente.com/x', // DNS sem resposta: falha fechada
  ]) {
    assertEquals(await linkPreviewAllowed(texto, DNS), false, texto)
  }
})

Deno.test('linkPreviewAllowed - basta UMA URL não pública no meio de URLs públicas para desligar', async () => {
  assertEquals(await linkPreviewAllowed('https://exemplo.com.br/a e http://kong:8000/x e https://outro.com.br/b', DNS), false)
})

Deno.test('linkPreviewAllowed - URLs demais no texto: desliga sem conferir uma a uma', async () => {
  const muitas = Array.from({ length: 12 }, (_, i) => `https://exemplo.com.br/${i}`).join(' ')
  assertEquals(await linkPreviewAllowed(muitas, PROIBIDO), false)
})

Deno.test('linkPreviewAllowed - até o teto de URLs ainda confere uma a uma e liga se todas forem públicas', async () => {
  const oito = Array.from({ length: 8 }, (_, i) => `https://exemplo.com.br/${i}`).join(' ')
  assertEquals(await linkPreviewAllowed(oito, DNS), true)
  assertEquals(await linkPreviewAllowed(`${oito} http://kong:8000/x`, DNS), false) // a 9ª já passa do teto
})

Deno.test('linkPreviewAllowed - texto gigante ou URL gigante desliga sem consultar DNS', async () => {
  assertEquals(await linkPreviewAllowed(`https://exemplo.com.br/ ${'a'.repeat(20_001)}`, PROIBIDO), false)
  assertEquals(await linkPreviewAllowed(`https://exemplo.com.br/${'a'.repeat(2100)}`, PROIBIDO), false)
})

Deno.test('extractUrls - acha a URL EMBUTIDA em outra (um extrator diferente do nosso poderia escolher a de dentro)', () => {
  assertEquals(extractUrls('www.ok.com/?u=https://alvo.interno/x'), ['https://www.ok.com/?u=https://alvo.interno/x', 'https://alvo.interno/x'])
  assertEquals(extractUrls('http://ok.com/redir?to=http://kong:8000/x').length, 2)
})

Deno.test('extractUrls - marcação do WhatsApp e reticências coladas ao fim saem da URL', () => {
  assertEquals(extractUrls('*https://exemplo.com.br/a*'), ['https://exemplo.com.br/a'])
  assertEquals(extractUrls('_https://exemplo.com.br/a_ ~https://outro.com.br/b~ https://exemplo.com.br/c…'), [
    'https://exemplo.com.br/a',
    'https://outro.com.br/b',
    'https://exemplo.com.br/c',
  ])
})

Deno.test('linkPreviewAllowed - a URL interna escondida atrás de pontuação ou marcação ainda é conferida', async () => {
  for (const texto of ['veja *http://kong:8000/x*', 'veja (http://169.254.169.254/).', 'veja _http://10.0.0.5/x_']) {
    assertEquals(await linkPreviewAllowed(texto, DNS), false, texto)
  }
})

Deno.test('extractUrls - sequência enorme de pontuação termina rápido (sem regex quadrático)', () => {
  const t0 = performance.now()
  extractUrls(`https://exemplo.com.br/${'.'.repeat(15_000)}`)
  extractUrls(`www.${'*_~'.repeat(5_000)}`)
  assertEquals(performance.now() - t0 < 500, true)
})

Deno.test('linkPreviewAllowed - URL com porta não padrão ou credenciais desliga (mesma regra do guard de mídia)', async () => {
  for (const texto of ['veja https://exemplo.com.br:8443/x', 'veja https://u:p@exemplo.com.br/x']) {
    assertEquals(await linkPreviewAllowed(texto, DNS), false, texto)
  }
})
