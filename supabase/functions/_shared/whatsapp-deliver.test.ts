import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { deliverInteractive } from './whatsapp-deliver.ts'
import type { InteractiveMessage } from './interactive-types.ts'
import type { DnsResolver } from './api/url-guard.ts'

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

// ─── carrossel: a Evolution baixa cada imageUrl FORA do filtro de egress ───────────────────────────────────
//
// O guard fica aqui (servidor), e não em validateInteractive, porque o validador tem um espelho no front com a mesma
// tabela de casos. Cartão com imagem que não é pública => nem tenta o carrossel: degrada para o texto equivalente.

const dnsPara = (tabela: Record<string, string[]>): DnsResolver => (host, tipo) =>
  Promise.resolve(tipo === 'A' ? (tabela[host] ?? []) : [])

const carrossel = (...imageUrls: string[]): InteractiveMessage => ({
  v: 1,
  kind: 'carousel',
  carousel: { cards: imageUrls.map((imageUrl, i) => ({ body: `Card ${i}`, imageUrl, buttons: [] })) },
})

function fetchCapturando(urls: string[]): typeof fetch {
  return (async (url: string) => {
    urls.push(url)
    return new Response(JSON.stringify({ key: {} }), { status: 200 })
  }) as unknown as typeof fetch
}

Deno.test('deliverInteractive - carrossel com imageUrl de rede interna NÃO chama o carrossel: degrada direto para o texto', async () => {
  const urls: string[] = []
  const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel('https://93.184.216.34/a.jpg', 'http://kong:8000/x.jpg'), 'Corpo', 0, fetchCapturando(urls))
  assertEquals(urls, ['https://evo.test/message/sendText/minhaInstancia'])
  assertEquals(result.ok, true)
  assertEquals(result.degraded, true)
  assertEquals(String(result.degradedReason).includes('imageUrl'), true)
})

Deno.test('deliverInteractive - carrossel só com imageUrl pública segue para o endpoint do carrossel (IP público literal, sem DNS)', async () => {
  const urls: string[] = []
  const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel('https://93.184.216.34/a.jpg'), 'Corpo', 0, fetchCapturando(urls))
  assertEquals(urls, ['https://evo.test/message/sendCarousel/minhaInstancia'])
  assertEquals(result.degraded, false)
})

Deno.test('deliverInteractive - imageUrl: domínio que RESOLVE para IP interno degrada; domínio público (inclusive começando com número) segue', async () => {
  const dns = dnsPara({ 'interno.cliente.com': ['10.0.0.5'], '10.empresa.com.br': ['93.184.216.34'] })

  const bloqueado: string[] = []
  const r1 = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel('https://interno.cliente.com/a.jpg'), 'Corpo', 0, fetchCapturando(bloqueado), dns)
  assertEquals(bloqueado, ['https://evo.test/message/sendText/minhaInstancia'])
  assertEquals(r1.degraded, true)

  const liberado: string[] = []
  const r2 = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel('https://10.empresa.com.br/a.jpg'), 'Corpo', 0, fetchCapturando(liberado), dns)
  assertEquals(liberado, ['https://evo.test/message/sendCarousel/minhaInstancia'])
  assertEquals(r2.degraded, false)
})

Deno.test('deliverInteractive - o guard de imageUrl só vale para carrossel: mensagem de botões não faz consulta de DNS', async () => {
  const proibido: DnsResolver = () => {
    throw new Error('não deveria resolver DNS para mensagem que não é carrossel')
  }
  const urls: string[] = []
  await deliverInteractive(TARGET, INSTANCE, '5511999998888', REPLY_MSG, 'Corpo', 0, fetchCapturando(urls), proibido)
  assertEquals(urls, ['https://evo.test/message/sendButtons/minhaInstancia'])
})

// --- Achados da revisão independente (2026-11-08): o que vai à Evolution é a URL NORMALIZADA que o guard avaliou ---

function fetchCapturandoCorpos(corpos: Record<string, unknown>[]): typeof fetch {
  return (async (_url: string, init?: RequestInit) => {
    corpos.push(JSON.parse(String(init?.body ?? '{}')))
    return new Response(JSON.stringify({ key: {} }), { status: 200 })
  }) as unknown as typeof fetch
}

const DNS_CDN = dnsPara({ 'cdn.exemplo.com.br': ['93.184.216.34'], 'outro.exemplo.com.br': ['93.184.216.34'] })

Deno.test('deliverInteractive - carrossel envia à Evolution a imageUrl NORMALIZADA, não a string crua do cartão', async () => {
  // O guard avalia a URL normalizada; se o payload levasse a crua, o valor validado e o enviado podiam divergir.
  const casos: [string, string][] = [
    ['HTTPS://CDN.Exemplo.com.br/a b.jpg', 'https://cdn.exemplo.com.br/a%20b.jpg'],
    ['https://cdn.exemplo\t.com.br/a.jpg', 'https://cdn.exemplo.com.br/a.jpg'], // tabulação dentro do host
    ['https://cdn.exemplo.com.br\\a.jpg', 'https://cdn.exemplo.com.br/a.jpg'], // barra invertida vira barra
    ['  https://cdn.exemplo.com.br/a.jpg  ', 'https://cdn.exemplo.com.br/a.jpg'],
  ]
  for (const [crua, esperada] of casos) {
    const corpos: Record<string, unknown>[] = []
    const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel(crua), 'Corpo', 0, fetchCapturandoCorpos(corpos), DNS_CDN)
    assertEquals(result.degraded, false, crua)
    const cards = corpos[0].cards as { imageUrl: string }[]
    assertEquals(cards[0].imageUrl, esperada, crua)
  }
})

Deno.test('deliverInteractive - normalizar as imagens não muta a mensagem recebida', async () => {
  const msg = carrossel('HTTPS://CDN.Exemplo.com.br/a.jpg')
  await deliverInteractive(TARGET, INSTANCE, '5511999998888', msg, 'Corpo', 0, fetchCapturando([]), DNS_CDN)
  assertEquals(msg.carousel!.cards[0].imageUrl, 'HTTPS://CDN.Exemplo.com.br/a.jpg')
})

Deno.test('deliverInteractive - cartão sem imageUrl (vazia) não é bloqueado e não consulta DNS', async () => {
  const proibido: DnsResolver = () => {
    throw new Error('não deveria resolver DNS para imageUrl vazia')
  }
  const urls: string[] = []
  const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel(''), 'Corpo', 0, fetchCapturando(urls), proibido)
  assertEquals(urls, ['https://evo.test/message/sendCarousel/minhaInstancia'])
  assertEquals(result.degraded, false)
})

Deno.test('deliverInteractive - imageUrl sem resposta de DNS degrada para texto, com motivo claro e marcada como do guard', async () => {
  const urls: string[] = []
  const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel('https://sem-dns.cliente.com/a.jpg'), 'Corpo', 0, fetchCapturando(urls), dnsPara({}))
  assertEquals(urls, ['https://evo.test/message/sendText/minhaInstancia'])
  assertEquals(result.mediaGuardBlocked, true)
  assertEquals(String(result.degradedReason).includes('DNS sem resposta'), true)
})

Deno.test('deliverInteractive - mediaGuardBlocked marca só a degradação do guard, não a causada por um 4xx da Evolution', async () => {
  const interna = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel('http://kong:8000/x.jpg'), 'Corpo', 0, fetchCapturando([]), dnsPara({}))
  assertEquals(interna.degraded, true)
  assertEquals(interna.mediaGuardBlocked, true)

  // O circuit breaker de interativas conta degradação por falha da instância; a do guard não pode entrar nessa conta.
  let chamada = 0
  const evo4xx = (async () => {
    chamada++
    return chamada === 1 ? new Response('payload inválido', { status: 400 }) : new Response('{}', { status: 200 })
  }) as unknown as typeof fetch
  const porErro = await deliverInteractive(TARGET, INSTANCE, '5511999998888', REPLY_MSG, 'Corpo', 0, evo4xx)
  assertEquals(porErro.degraded, true)
  assertEquals(porErro.mediaGuardBlocked, undefined)
})

Deno.test('deliverInteractive - cartões com a MESMA imageUrl fazem uma consulta de DNS, não uma por cartão', async () => {
  let consultas = 0
  const contando: DnsResolver = (host, tipo) => {
    consultas++
    return Promise.resolve(tipo === 'A' && host === 'cdn.exemplo.com.br' ? ['93.184.216.34'] : [])
  }
  const urls: string[] = []
  const unica = 'https://cdn.exemplo.com.br/a.jpg'
  await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel(unica, unica, unica), 'Corpo', 0, fetchCapturando(urls), contando)
  assertEquals(consultas, 2) // A e AAAA de UMA URL, não de três
  assertEquals(urls, ['https://evo.test/message/sendCarousel/minhaInstancia'])
})

Deno.test('deliverInteractive - imageUrl que não é texto (jsonb) degrada para texto em vez de lançar', async () => {
  const msg = { v: 1, kind: 'carousel', carousel: { cards: [{ body: 'Card', imageUrl: 123, buttons: [] }] } } as unknown as InteractiveMessage
  const urls: string[] = []
  const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', msg, 'Corpo', 0, fetchCapturando(urls), dnsPara({}))
  assertEquals(urls, ['https://evo.test/message/sendText/minhaInstancia'])
  assertEquals(result.mediaGuardBlocked, true)
})

Deno.test('deliverInteractive - carrossel com cartões demais degrada ANTES de consultar DNS (sem rajada de consultas)', async () => {
  const proibido: DnsResolver = () => {
    throw new Error('não deveria consultar DNS com cartões demais')
  }
  const urls: string[] = []
  const cartoes = Array.from({ length: 11 }, (_, i) => `https://cdn${i}.exemplo.com.br/a.jpg`)
  const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel(...cartoes), 'Corpo', 0, fetchCapturando(urls), proibido)
  assertEquals(urls, ['https://evo.test/message/sendText/minhaInstancia'])
  assertEquals(result.mediaGuardBlocked, true)
  assertEquals(String(result.degradedReason).includes('11 cartões'), true)
})

Deno.test('deliverInteractive - cartão sem imagem (vazia ou só espaços) vai à Evolution com imageUrl vazia, nunca a string crua', async () => {
  for (const vazia of ['', '   ']) {
    const corpos: Record<string, unknown>[] = []
    await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel(vazia), 'Corpo', 0, fetchCapturandoCorpos(corpos), dnsPara({}))
    const cards = corpos[0].cards as { imageUrl: string }[]
    assertEquals(cards[0].imageUrl, '', JSON.stringify(vazia))
  }
})
