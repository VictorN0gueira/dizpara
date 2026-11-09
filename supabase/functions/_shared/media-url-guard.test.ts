// Testes do guard da URL de mídia que a EVOLUTION vai baixar (ações send_whatsapp dos motores de automação).
// A Evolution roda fora do filtro de egress da VPS: sem conferir a URL, um owner/admin apontava `media_url` para um
// serviço interno e a Evolution entregava o corpo como documento ao número do lead. Resolvedor simulado: nenhum
// teste faz rede.
//
// Rodar: deno test --allow-env --allow-read _shared/media-url-guard.test.ts

import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { allowedMediaUrl } from './media-url-guard.ts'
import type { DnsResolver } from './api/url-guard.ts'

const dnsPara = (tabela: Record<string, string[]>): DnsResolver => (host, tipo) =>
  Promise.resolve(tipo === 'A' ? (tabela[host] ?? []) : [])

Deno.test('allowedMediaUrl: URL vazia ou só espaços => sem mídia e SEM bloqueio (nada a avisar)', async () => {
  assertEquals(await allowedMediaUrl('', dnsPara({})), { url: '', blocked: false })
  assertEquals(await allowedMediaUrl('   ', dnsPara({})), { url: '', blocked: false })
})

Deno.test('allowedMediaUrl: domínio que resolve para IP público passa (URL aparada)', async () => {
  const dns = dnsPara({ 'cdn.exemplo.com.br': ['93.184.216.34'], '10.empresa.com.br': ['93.184.216.34'] })
  assertEquals(await allowedMediaUrl('  https://cdn.exemplo.com.br/logo.png  ', dns), { url: 'https://cdn.exemplo.com.br/logo.png', blocked: false })
  assertEquals((await allowedMediaUrl('https://10.empresa.com.br/a.pdf', dns)).blocked, false)
})

Deno.test('allowedMediaUrl: serviço interno, IP interno e domínio que RESOLVE para interno são bloqueados', async () => {
  const dns = dnsPara({ '127.0.0.1.nip.io': ['127.0.0.1'], '172-18-0-4.nip.io': ['172.18.0.4'], 'cgnat.cliente.com': ['100.64.0.9'] })
  for (const url of ['http://kong:8000/x', 'http://meta:8080/tables', 'http://10.0.0.5/x', 'http://[::1]/x', 'http://127.0.0.1.nip.io/x', 'http://172-18-0-4.nip.io:8080/x', 'https://cgnat.cliente.com/x']) {
    assertEquals(await allowedMediaUrl(url, dns), { url: '', blocked: true, reason: 'blocked' }, url)
  }
})

Deno.test('allowedMediaUrl: DNS sem resposta, erro de DNS e protocolo que não é http(s) => bloqueado (falha fechada)', async () => {
  assertEquals(await allowedMediaUrl('https://sem-dns.cliente.com/x', dnsPara({})), { url: '', blocked: true, reason: 'unresolved' })
  const quebrado: DnsResolver = () => Promise.reject(new Error('timeout'))
  assertEquals(await allowedMediaUrl('https://qualquer.cliente.com/x', quebrado), { url: '', blocked: true, reason: 'unresolved' })
  for (const url of ['file:///etc/passwd', 'ftp://exemplo.com/x', 'nao-e-url']) {
    assertEquals(await allowedMediaUrl(url, dnsPara({ 'exemplo.com': ['93.184.216.34'] })), { url: '', blocked: true, reason: 'protocol' }, url)
  }
})

Deno.test('allowedMediaUrl: uma falha PASSAGEIRA de DNS é repetida uma vez e a mídia legítima passa', async () => {
  let chamadas = 0
  const instavel: DnsResolver = (_host, tipo) => {
    chamadas++
    if (chamadas <= 2) return Promise.reject(new Error('timeout')) // 1a tentativa: A e AAAA falham
    return Promise.resolve(tipo === 'A' ? ['93.184.216.34'] : [])
  }
  assertEquals(await allowedMediaUrl('https://cdn.exemplo.com.br/a.png', instavel), { url: 'https://cdn.exemplo.com.br/a.png', blocked: false })
  assertEquals(chamadas, 4)
})

Deno.test('allowedMediaUrl: DNS que continua sem resposta => "unresolved" após 2 tentativas; destino interno NÃO é repetido', async () => {
  let chamadas = 0
  const mudo: DnsResolver = () => {
    chamadas++
    return Promise.resolve([])
  }
  assertEquals(await allowedMediaUrl('https://sem-dns.cliente.com/x', mudo), { url: '', blocked: true, reason: 'unresolved' })
  assertEquals(chamadas, 4)

  chamadas = 0
  const interno: DnsResolver = (_host, tipo) => {
    chamadas++
    return Promise.resolve(tipo === 'A' ? ['10.0.0.5'] : [])
  }
  assertEquals(await allowedMediaUrl('https://interno.cliente.com/x', interno), { url: '', blocked: true, reason: 'blocked' })
  assertEquals(chamadas, 2)
})

Deno.test('allowedMediaUrl: devolve a URL NORMALIZADA (a mesma que o guard avaliou), sem tabulação escondida no host', async () => {
  const dns = dnsPara({ 'kong.exemplo.com': ['93.184.216.34'], 'cdn.exemplo.com.br': ['93.184.216.34'] })
  assertEquals((await allowedMediaUrl('http://kong\t.exemplo.com/x.png', dns)).url, 'http://kong.exemplo.com/x.png')
  assertEquals((await allowedMediaUrl('HTTPS://CDN.Exemplo.com.br/a b.png', dns)).url, 'https://cdn.exemplo.com.br/a%20b.png')
})

// --- Achados da revisão independente (2026-11-08) ---

Deno.test('allowedMediaUrl: valor que NÃO é texto (jsonb com número, objeto ou nulo) é recusado sem lançar', async () => {
  // Cartão de carrossel e payload de automação vêm de jsonb: `imageUrl: 123` lançava TypeError em `.trim()`.
  for (const valor of [123, {}, [], null, undefined, true]) {
    assertEquals(await allowedMediaUrl(valor as unknown as string, dnsPara({})), { url: '', blocked: true, reason: 'protocol' }, String(valor))
  }
})

Deno.test('allowedMediaUrl: URL legítima com query assinada e fragmento sai sem alteração útil; porta padrão por extenso é normalizada', async () => {
  // Regressão para mídia legítima: o Storage assinado (`?token=<jwt>`) e o fragmento não podem ser reescritos de um jeito que
  // quebre o download. Só as portas 80 e 443 existem para o guard (o `URL` apaga a padrão do esquema).
  const dns = dnsPara({ 'api.exemplo.com.br': ['93.184.216.34'] })
  const assinada = 'https://api.exemplo.com.br/storage/v1/object/sign/campaign-media/org/arq.pdf?token=eyJhbGci.a-b_c%2Fd+e'
  assertEquals((await allowedMediaUrl(assinada, dns)).url, assinada)
  assertEquals((await allowedMediaUrl('https://api.exemplo.com.br/a.png#frag', dns)).url, 'https://api.exemplo.com.br/a.png#frag')
  assertEquals((await allowedMediaUrl('https://api.exemplo.com.br:443/a.png', dns)).url, 'https://api.exemplo.com.br/a.png')
  assertEquals((await allowedMediaUrl('http://api.exemplo.com.br:80/a.png', dns)).url, 'http://api.exemplo.com.br/a.png')
})

Deno.test('allowedMediaUrl: porta explícita fora de 80/443 é recusada SEM consultar DNS (os serviços da stack ouvem em portas não padrão)', async () => {
  let chamadas = 0
  const dns: DnsResolver = (_host, tipo) => {
    chamadas++
    return Promise.resolve(tipo === 'A' ? ['93.184.216.34'] : [])
  }
  for (const url of [
    'https://api.exemplo.com.br:8443/a.png#frag',
    'http://api.exemplo.com.br:8000/x', // kong
    'http://api.exemplo.com.br:8080/x', // meta
    'http://api.exemplo.com.br:3000/x', // studio / painel do Easypanel
    'http://api.exemplo.com.br:22/x',
    'https://api.exemplo.com.br:80/a.png', // 80 em https NÃO é a padrão: continua explícita
    'http://api.exemplo.com.br:443/a.png',
  ]) {
    assertEquals(await allowedMediaUrl(url, dns), { url: '', blocked: true, reason: 'blocked' }, url)
  }
  assertEquals(chamadas, 0)
})

Deno.test('allowedMediaUrl: credenciais na URL (usuário, senha ou os dois) são recusadas como "blocked" (o texto do motivo as cita) sem consultar DNS', async () => {
  let chamadas = 0
  const dns: DnsResolver = () => {
    chamadas++
    return Promise.resolve(['93.184.216.34'])
  }
  for (const url of ['https://u:p@api.exemplo.com.br/a.png', 'https://usuario@api.exemplo.com.br/a.png', 'https://:senha@api.exemplo.com.br/a.png']) {
    assertEquals(await allowedMediaUrl(url, dns), { url: '', blocked: true, reason: 'blocked' }, url)
  }
  assertEquals(chamadas, 0)
})

Deno.test('allowedMediaUrl: "DNS sem resposta" fica lembrado por um tempo, então o 2º envio da mesma URL não repete a espera', async () => {
  let chamadas = 0
  const mudo: DnsResolver = () => {
    chamadas++
    return Promise.resolve([])
  }
  const memo = new Map<string, number>()
  assertEquals(await allowedMediaUrl('https://sem-dns.cliente.com/x', mudo, memo), { url: '', blocked: true, reason: 'unresolved' })
  assertEquals(chamadas, 4)
  assertEquals(await allowedMediaUrl('https://sem-dns.cliente.com/x', mudo, memo), { url: '', blocked: true, reason: 'unresolved' })
  assertEquals(chamadas, 4) // nenhuma consulta nova
})

Deno.test('allowedMediaUrl: a lembrança do "sem resposta" expira, e público ou interno NUNCA entram na memória', async () => {
  let chamadas = 0
  const mudo: DnsResolver = () => {
    chamadas++
    return Promise.resolve([])
  }
  const expirada = new Map<string, number>([['sem-dns.cliente.com', Date.now() - 1]])
  await allowedMediaUrl('https://sem-dns.cliente.com/x', mudo, expirada)
  assertEquals(chamadas, 4) // lembrança vencida: consultou de novo

  // Guardar o "público" alargaria a janela de troca de DNS; o "interno" já é barato. Só o negativo é lembrado.
  const dns = dnsPara({ 'ok.exemplo.com.br': ['93.184.216.34'], 'int.cliente.com': ['10.0.0.5'] })
  const memo = new Map<string, number>()
  await allowedMediaUrl('https://ok.exemplo.com.br/a', dns, memo)
  await allowedMediaUrl('https://int.cliente.com/a', dns, memo)
  assertEquals(memo.size, 0)
})

Deno.test('allowedMediaUrl: a memória do "sem resposta" é por HOST: outro caminho do mesmo host não repete a espera e o token não fica retido', async () => {
  let chamadas = 0
  const mudo: DnsResolver = () => {
    chamadas++
    return Promise.resolve([])
  }
  const memo = new Map<string, number>()
  await allowedMediaUrl('https://sem-dns.cliente.com/a.pdf?token=SEGREDO-DO-CLIENTE', mudo, memo)
  assertEquals(chamadas, 4)
  assertEquals([...memo.keys()], ['sem-dns.cliente.com']) // só o host: o ?token= não fica na memória do worker
  await allowedMediaUrl('https://sem-dns.cliente.com/outro/caminho.png', mudo, memo)
  assertEquals(chamadas, 4) // nenhuma consulta nova
})

Deno.test('allowedMediaUrl: hostname maior que o limite do DNS não é lembrado (um tenant não enche a memória do worker)', async () => {
  const mudo: DnsResolver = () => Promise.resolve([])
  const memo = new Map<string, number>()
  const longo = ['a', 'b', 'c', 'd'].map((letra) => letra.repeat(63)).join('.') + '.com' // 259 caracteres
  const resultado = await allowedMediaUrl(`https://${longo}/x`, mudo, memo)
  assertEquals(resultado.reason, 'unresolved') // chegou a consultar o DNS e não achou
  assertEquals(memo.size, 0)
})
