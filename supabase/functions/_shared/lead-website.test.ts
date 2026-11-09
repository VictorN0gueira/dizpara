import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { leadWebsiteOrNull } from './lead-website.ts'

// O CHECK `^https?://` de `leads.website` (migration 633) recusa o resto, e o insert do collect-leads é em lote.

Deno.test('leadWebsiteOrNull: http(s) passa como veio, só cortando as pontas', () => {
  assertEquals(leadWebsiteOrNull('https://loja.com.br/contato'), 'https://loja.com.br/contato')
  assertEquals(leadWebsiteOrNull('  http://loja.com.br  '), 'http://loja.com.br')
  assertEquals(leadWebsiteOrNull('HTTPS://Loja.com.br:8443/a?b=1'), 'HTTPS://Loja.com.br:8443/a?b=1')
})

Deno.test('leadWebsiteOrNull: tudo que não é http(s) vira null (o lead entra sem site em vez de derrubar o lote)', () => {
  const casos: unknown[] = [
    'javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,x', 'vbscript:msgbox(1)', 'file:///etc/passwd', 'ftp://loja.com.br',
    'www.loja.com.br', 'loja.com.br', '//loja.com.br', 'https:loja.com.br', 'https:/loja.com.br', 'http://',
    'https://user:pass@loja.com.br', 'https://paypal.com@evil.com', 'https://loja.com.br/a\r\nSet-Cookie: x=1', 'https://loja.com.br/\tb',
    '', '   ', null, undefined, 123, {}, [],
  ]
  for (const caso of casos) assertEquals(leadWebsiteOrNull(caso), null, JSON.stringify(caso))
})

Deno.test('leadWebsiteOrNull: tudo que devolve começa com http(s):// (é o que o CHECK do banco exige)', () => {
  for (const caso of ['https://a.com', ' http://b.com/x ', 'HtTpS://c.com']) {
    const v = leadWebsiteOrNull(caso)
    assertEquals(/^https?:\/\//i.test(v ?? ''), true, caso)
  }
})
