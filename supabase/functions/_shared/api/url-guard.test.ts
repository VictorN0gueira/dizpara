// Testes do guard de host dos webhooks de saída. Foco: IP literal (v4/v6 em todas as
// grafias que o WHATWG URL normaliza) e nomes internos nunca passam; endereços
// públicos de verdade passam.
//
// Rodar: deno test --allow-env --allow-read _shared/api/url-guard.test.ts

import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { classifyWebhookHost, type DnsResolver, isBlockedWebhookHost, isBlockedWebhookUrl } from './url-guard.ts'

const host = (url: string) => new URL(url).hostname

Deno.test('IPv4 reservado/privado/especial é bloqueado (CIDR completo, não só os endereços famosos)', () => {
  const blocked = [
    '0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.254', '127.0.0.1', '127.8.8.8',
    '169.254.169.254', '169.254.170.2', '172.16.0.1', '172.31.255.255', '192.0.0.8', '192.0.2.1', '192.168.1.1',
    '198.18.0.1', '198.19.255.255', '198.51.100.7', '203.0.113.9', '224.0.0.1', '239.255.255.250', '240.0.0.1',
    '255.255.255.255',
  ]
  for (const ip of blocked) assertEquals(isBlockedWebhookHost(ip), true, `${ip} deveria ser bloqueado`)
})

Deno.test('IPv4 público passa (inclusive vizinhos das faixas bloqueadas)', () => {
  const allowed = ['8.8.8.8', '1.1.1.1', '100.63.255.255', '100.128.0.1', '172.15.255.255', '172.32.0.1', '198.17.255.255', '198.20.0.1', '191.252.1.1']
  for (const ip of allowed) assertEquals(isBlockedWebhookHost(ip), false, `${ip} deveria passar`)
})

Deno.test('grafias exóticas de IPv4 (decimal, octal, hex) são normalizadas pelo URL e bloqueadas', () => {
  for (const url of ['https://2130706433/', 'https://0x7f000001/', 'https://0177.0.0.1/', 'https://127.1/', 'https://0/']) {
    assertEquals(isBlockedWebhookUrl(url), true, `${url} deveria ser bloqueada`)
  }
})

Deno.test('IPv6 reservado é bloqueado, incluindo os que o guard antigo deixava passar', () => {
  const blocked = [
    'https://[::]/', 'https://[::1]/', 'https://[::7f00:1]/', 'https://[64:ff9b::7f00:1]/', 'https://[::ffff:127.0.0.1]/',
    'https://[::ffff:10.0.0.1]/', 'https://[fe80::1]/', 'https://[fec0::1]/', 'https://[fc00::1]/', 'https://[fd12:3456::1]/',
    'https://[ff02::1]/', 'https://[2002:7f00:1::]/', 'https://[2002:a00:1::]/', 'https://[2001:db8::1]/', 'https://[2001::1]/',
    'https://[100::1]/',
    'https://[64:ff9b:1::7f00:1]/', // NAT64 de uso local (RFC 8215), qualquer IPv4 embutido
    'https://[64:ff9b:1::808:808]/',
    'https://[::ffff:0:7f00:1]/', 'https://[::ffff:0:808:808]/', // SIIT (RFC 2765)
  ]
  for (const url of blocked) assertEquals(isBlockedWebhookUrl(url), true, `${url} deveria ser bloqueada`)
})

Deno.test('IPv6 público passa', () => {
  for (const url of ['https://[2606:4700:4700::1111]/', 'https://[2a00:1450:4001:81b::200e]/', 'https://[64:ff9b::808:808]/']) {
    assertEquals(isBlockedWebhookUrl(url), false, `${url} deveria passar`)
  }
})

Deno.test('nomes internos (localhost, .local, .internal, rótulo único) são bloqueados; domínios públicos passam', () => {
  for (const name of ['localhost', 'LOCALHOST', 'foo.localhost', 'servidor', 'db.internal', 'impressora.local', 'x.localdomain', 'kong', 'meta.google.internal']) {
    assertEquals(isBlockedWebhookHost(name), true, `${name} deveria ser bloqueado`)
  }
  for (const name of ['hooks.zapier.com', 'n8n.minhaempresa.com.br', 'webhook.site', 'a.b.c.example.org', '10.empresa.com']) {
    assertEquals(isBlockedWebhookHost(name), false, `${name} deveria passar`)
  }
})

Deno.test('URL com porta, caminho e query: o que vale é o host', () => {
  assertEquals(isBlockedWebhookUrl('https://hooks.zapier.com:8443/catch/1/abc?x=1'), false)
  assertEquals(isBlockedWebhookUrl('https://10.0.0.5:443/hook'), true)
  assertEquals(host('https://[::1]:8080/x'), '[::1]')
  assertEquals(isBlockedWebhookUrl('https://[::1]:8080/x'), true)
})

Deno.test('entrada inválida é tratada como bloqueada (fail-closed)', () => {
  assertEquals(isBlockedWebhookUrl('isso nao e url'), true)
  assertEquals(isBlockedWebhookUrl(''), true)
  assertEquals(isBlockedWebhookHost(''), true)
  assertEquals(isBlockedWebhookHost('[gggg::1]'), true)
})

// ─── classificador com DNS (cadastro e despacho usam a MESMA regra) ──────────────────────────────────────────
// QA ao vivo 2026-10-03: o cadastro aceitava 127.0.0.1.nip.io (resolve a 127.0.0.1) e o despacho o recusava por
// um regex de PREFIXO aplicado ao hostname inteiro, que também barrava domínios legítimos como 10.empresa.com.br.

function fakeDns(table: Record<string, { A?: string[]; AAAA?: string[] }>): { resolve: DnsResolver; calls: string[] } {
  const calls: string[] = []
  const resolve: DnsResolver = (hostname, type) => {
    calls.push(`${hostname}:${type}`)
    return Promise.resolve(table[hostname]?.[type] ?? [])
  }
  return { resolve, calls }
}

Deno.test('classifyWebhookHost: domínio que resolve só para IP público => public (inclusive nome que COMEÇA com número)', async () => {
  const dns = fakeDns({
    'hooks.empresa.com.br': { A: ['93.184.216.34'] },
    '10.empresa.com.br': { A: ['93.184.216.34'] },
    '127.exemplo.com': { A: ['8.8.8.8'], AAAA: ['2606:4700:4700::1111'] },
  })
  for (const url of ['https://hooks.empresa.com.br/x', 'https://10.empresa.com.br/x', 'https://127.exemplo.com/x']) {
    assertEquals(await classifyWebhookHost(url, dns.resolve), 'public', url)
  }
})

Deno.test('classifyWebhookHost: domínio que resolve para IP interno/reservado => blocked (nip.io, CGNAT, link-local, ::1, misto)', async () => {
  const dns = fakeDns({
    '127.0.0.1.nip.io': { A: ['127.0.0.1'] },
    'interno.cliente.com': { A: ['10.0.0.5'] },
    'cgnat.cliente.com': { A: ['100.64.0.1'] },
    'ecs.cliente.com': { A: ['169.254.170.2'] },
    'v6.cliente.com': { AAAA: ['::1'] },
    'misto.cliente.com': { A: ['93.184.216.34', '192.168.1.10'] },
    'ula.cliente.com': { AAAA: ['fd00::1'] },
  })
  for (const host of ['127.0.0.1.nip.io', 'interno.cliente.com', 'cgnat.cliente.com', 'ecs.cliente.com', 'v6.cliente.com', 'misto.cliente.com', 'ula.cliente.com']) {
    assertEquals(await classifyWebhookHost(`https://${host}/x`, dns.resolve), 'blocked', host)
  }
})

Deno.test('classifyWebhookHost: sem registro DNS (ou resolvedor falhando) => unresolved, nunca blocked nem erro', async () => {
  const dns = fakeDns({})
  assertEquals(await classifyWebhookHost('https://ainda-nao-existe.cliente.com/x', dns.resolve), 'unresolved')
  const boom: DnsResolver = () => Promise.reject(new Error('NotCapable'))
  assertEquals(await classifyWebhookHost('https://qualquer.cliente.com/x', boom), 'unresolved')
})

Deno.test('classifyWebhookHost: IP literal e nome interno são decididos SEM consultar DNS', async () => {
  const dns = fakeDns({})
  assertEquals(await classifyWebhookHost('https://10.0.0.5/x', dns.resolve), 'blocked')
  assertEquals(await classifyWebhookHost('https://[::1]/x', dns.resolve), 'blocked')
  assertEquals(await classifyWebhookHost('https://meta.google.internal/x', dns.resolve), 'blocked')
  assertEquals(await classifyWebhookHost('https://kong/x', dns.resolve), 'blocked')
  assertEquals(await classifyWebhookHost('https://8.8.8.8/x', dns.resolve), 'public')
  assertEquals(await classifyWebhookHost('not a url', dns.resolve), 'blocked')
  assertEquals(dns.calls, [], 'nenhuma consulta DNS para literal/nome interno')
})

Deno.test('ponto final REPETIDO não esconde um host interno (kong.., localhost.., foo.internal..)', () => {
  for (const h of ['kong..', 'localhost..', 'foo.internal..', 'a.local...', '127.0.0.1..']) {
    assertEquals(isBlockedWebhookHost(h), true, h)
  }
})

Deno.test('isBlockedWebhookUrl: ponto final repetido em host interno => bloqueado', () => {
  for (const url of ['http://kong../x', 'http://localhost../x', 'http://foo.internal../x']) {
    assertEquals(isBlockedWebhookUrl(url), true, url)
  }
})
