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

// --- Entrega por CONTEÚDO (2026-11-08): a Evolution segue redirecionamento, então ela nunca recebe a URL do cartão ---

const IMG = new Uint8Array([1, 2, 3])
const IMG_B64 = 'AQID' // base64 de [1, 2, 3]

/** O fetch que baixa as imagens dos cartões (distinto do que fala com a Evolution): registra o pedido e devolve 3 bytes. */
function fetchImagens(pedidos: string[]): typeof fetch {
  return (async (url: string) => {
    pedidos.push(url)
    return new Response(IMG as unknown as BodyInit, { status: 200 })
  }) as unknown as typeof fetch
}

/** O fetch da Evolution, registrando a URL chamada e o corpo enviado. */
function fetchEvo(urls: string[], corpos: Record<string, unknown>[]): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    urls.push(url)
    corpos.push(JSON.parse(String(init?.body ?? '{}')))
    return new Response(JSON.stringify({ key: {} }), { status: 200 })
  }) as unknown as typeof fetch
}

const imagemDoCartao = (corpo: Record<string, unknown>, i = 0): string => (corpo.cards as { imageUrl: string }[])[i].imageUrl

Deno.test('deliverInteractive - carrossel com imageUrl de rede interna NÃO chama o carrossel: degrada direto para o texto', async () => {
  const urls: string[] = []
  const pedidos: string[] = []
  const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel('https://93.184.216.34/a.jpg', 'http://kong:8000/x.jpg'), 'Corpo', 0, fetchCapturando(urls), undefined, fetchImagens(pedidos))
  assertEquals(urls, ['https://evo.test/message/sendText/minhaInstancia'])
  assertEquals(result.ok, true)
  assertEquals(result.degraded, true)
  assertEquals(result.mediaGuardBlocked, true)
  assertEquals(pedidos.includes('http://kong:8000/x.jpg'), false)
})

Deno.test('deliverInteractive - carrossel só com imagem pública: o nosso processo baixa e a Evolution recebe o CONTEÚDO em base64, nunca a URL', async () => {
  const urls: string[] = []
  const corpos: Record<string, unknown>[] = []
  const pedidos: string[] = []
  const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel('https://93.184.216.34/a.jpg'), 'Corpo', 0, fetchEvo(urls, corpos), undefined, fetchImagens(pedidos))
  assertEquals(urls, ['https://evo.test/message/sendCarousel/minhaInstancia'])
  assertEquals(pedidos, ['https://93.184.216.34/a.jpg'])
  assertEquals(imagemDoCartao(corpos[0]), IMG_B64)
  assertEquals(JSON.stringify(corpos[0]).includes('93.184.216.34'), false) // a URL do cartão nunca chega à Evolution
  assertEquals(result.degraded, false)
})

Deno.test('deliverInteractive - imageUrl: domínio que RESOLVE para IP interno degrada; domínio público (inclusive começando com número) segue', async () => {
  const dns = dnsPara({ 'interno.cliente.com': ['10.0.0.5'], '10.empresa.com.br': ['93.184.216.34'] })

  const bloqueado: string[] = []
  const r1 = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel('https://interno.cliente.com/a.jpg'), 'Corpo', 0, fetchCapturando(bloqueado), dns, fetchImagens([]))
  assertEquals(bloqueado, ['https://evo.test/message/sendText/minhaInstancia'])
  assertEquals(r1.degraded, true)

  const liberado: string[] = []
  const r2 = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel('https://10.empresa.com.br/a.jpg'), 'Corpo', 0, fetchCapturando(liberado), dns, fetchImagens([]))
  assertEquals(liberado, ['https://evo.test/message/sendCarousel/minhaInstancia'])
  assertEquals(r2.degraded, false)
})

Deno.test('deliverInteractive - baixa a URL NORMALIZADA que o guard aprovou (tabulação, barra invertida, maiúsculas, espaço) e entrega o conteúdo', async () => {
  const casos: [string, string][] = [
    ['HTTPS://CDN.Exemplo.com.br/a b.jpg', 'https://cdn.exemplo.com.br/a%20b.jpg'],
    ['https://cdn.exemplo\t.com.br/a.jpg', 'https://cdn.exemplo.com.br/a.jpg'], // tabulação dentro do host
    ['https://cdn.exemplo.com.br\\a.jpg', 'https://cdn.exemplo.com.br/a.jpg'], // barra invertida vira barra
    ['  https://cdn.exemplo.com.br/a.jpg  ', 'https://cdn.exemplo.com.br/a.jpg'],
  ]
  for (const [crua, esperada] of casos) {
    const corpos: Record<string, unknown>[] = []
    const pedidos: string[] = []
    const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel(crua), 'Corpo', 0, fetchEvo([], corpos), DNS_CDN, fetchImagens(pedidos))
    assertEquals(result.degraded, false, crua)
    assertEquals(pedidos, [esperada], crua)
    assertEquals(imagemDoCartao(corpos[0]), IMG_B64, crua)
  }
})

Deno.test('deliverInteractive - baixar e embutir as imagens não muta a mensagem recebida', async () => {
  const msg = carrossel('HTTPS://CDN.Exemplo.com.br/a.jpg')
  await deliverInteractive(TARGET, INSTANCE, '5511999998888', msg, 'Corpo', 0, fetchCapturando([]), DNS_CDN, fetchImagens([]))
  assertEquals(msg.carousel!.cards[0].imageUrl, 'HTTPS://CDN.Exemplo.com.br/a.jpg')
})

Deno.test('deliverInteractive - cartões com a MESMA imagem fazem uma consulta de DNS e UM download, não um por cartão', async () => {
  let consultas = 0
  const contando: DnsResolver = (host, tipo) => {
    consultas++
    return Promise.resolve(tipo === 'A' && host === 'cdn.exemplo.com.br' ? ['93.184.216.34'] : [])
  }
  const urls: string[] = []
  const pedidos: string[] = []
  const unica = 'https://cdn.exemplo.com.br/a.jpg'
  await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel(unica, unica, unica), 'Corpo', 0, fetchCapturando(urls), contando, fetchImagens(pedidos))
  assertEquals(consultas, 2) // A e AAAA de UMA URL, não de três
  assertEquals(pedidos, [unica])
  assertEquals(urls, ['https://evo.test/message/sendCarousel/minhaInstancia'])
})

Deno.test('deliverInteractive - imagem que REDIRECIONA para rede interna é recusada: degrada para texto e a Evolution nunca recebe URL', async () => {
  const urls: string[] = []
  const corpos: Record<string, unknown>[] = []
  const redireciona = (async () => new Response(null, { status: 302, headers: { location: 'http://kong:8000/x' } })) as unknown as typeof fetch
  const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel('https://cdn.exemplo.com.br/hop1'), 'Corpo', 0, fetchEvo(urls, corpos), DNS_CDN, redireciona)
  assertEquals(urls, ['https://evo.test/message/sendText/minhaInstancia'])
  assertEquals(result.mediaGuardBlocked, true)
  assertEquals(String(result.degradedReason).includes('redireciona'), true)
  assertEquals(JSON.stringify(corpos).includes('hop1'), false)
})

Deno.test('deliverInteractive - imagem grande demais (acima de 4 MB) e falha de rede degradam para texto com motivo claro', async () => {
  const grande = (async () => new Response(IMG as unknown as BodyInit, { status: 200, headers: { 'content-length': '5000000' } })) as unknown as typeof fetch
  const r1 = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel('https://cdn.exemplo.com.br/a.jpg'), 'Corpo', 0, fetchCapturando([]), DNS_CDN, grande)
  assertEquals(r1.mediaGuardBlocked, true)
  assertEquals(String(r1.degradedReason).includes('grande demais'), true)

  const caiu = (async () => {
    throw new TypeError('boom')
  }) as unknown as typeof fetch
  const r2 = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel('https://cdn.exemplo.com.br/a.jpg'), 'Corpo', 0, fetchCapturando([]), DNS_CDN, caiu)
  assertEquals(r2.mediaGuardBlocked, true)
  assertEquals(String(r2.degradedReason).includes('falha de rede'), true)
})

Deno.test('deliverInteractive - as imagens dos cartões são baixadas EM SEQUÊNCIA (nunca duas ao mesmo tempo: memória do worker)', async () => {
  let emVoo = 0
  let picoEmVoo = 0
  const ordem: string[] = []
  const lento = (async (url: string) => {
    ordem.push(url)
    emVoo++
    picoEmVoo = Math.max(picoEmVoo, emVoo)
    await new Promise((r) => setTimeout(r, 15))
    emVoo--
    return new Response(IMG as unknown as BodyInit, { status: 200 })
  }) as unknown as typeof fetch
  const dns = dnsPara({ 'a.exemplo.com.br': ['93.184.216.34'], 'b.exemplo.com.br': ['93.184.216.35'], 'c.exemplo.com.br': ['93.184.216.36'] })
  const corpos: Record<string, unknown>[] = []
  const result = await deliverInteractive(
    TARGET, INSTANCE, '5511999998888',
    carrossel('https://a.exemplo.com.br/1.jpg', 'https://b.exemplo.com.br/2.jpg', 'https://c.exemplo.com.br/3.jpg'),
    'Corpo', 0, fetchEvo([], corpos), dns, lento,
  )
  assertEquals(result.degraded, false)
  assertEquals(picoEmVoo, 1)
  assertEquals(ordem, ['https://a.exemplo.com.br/1.jpg', 'https://b.exemplo.com.br/2.jpg', 'https://c.exemplo.com.br/3.jpg'])
  assertEquals([0, 1, 2].map((i) => imagemDoCartao(corpos[0], i)), [IMG_B64, IMG_B64, IMG_B64]) // cada cartão com a SUA imagem, na ordem
})

Deno.test('deliverInteractive - soma das imagens acima do teto do carrossel degrada para texto e para de baixar', async () => {
  const tres = new Uint8Array(3 * 1024 * 1024)
  const pedidos: string[] = []
  const grande = (async (url: string) => {
    pedidos.push(url)
    return new Response(tres as unknown as BodyInit, { status: 200, headers: { 'content-type': 'image/jpeg' } })
  }) as unknown as typeof fetch
  const hosts = ['a', 'b', 'c', 'd', 'e', 'f']
  const dns = dnsPara(Object.fromEntries(hosts.map((h, i) => [`${h}.exemplo.com.br`, [`93.184.216.${40 + i}`]])))
  const urls: string[] = []
  const result = await deliverInteractive(
    TARGET, INSTANCE, '5511999998888', carrossel(...hosts.map((h) => `https://${h}.exemplo.com.br/x.jpg`)), 'Corpo', 0, fetchCapturando(urls), dns, grande,
  )
  assertEquals(urls, ['https://evo.test/message/sendText/minhaInstancia'])
  assertEquals(result.mediaGuardBlocked, true)
  assertEquals(String(result.degradedReason).includes('somam mais que o limite'), true)
  assertEquals(pedidos.length, 5) // o 5º download estoura a soma; o 6º nem começa
})

Deno.test('deliverInteractive - cartões com a MESMA imagem grande: a soma é por CARTÃO (o corpo repete o base64), então estoura o teto e degrada', async () => {
  const quatroMb = new Uint8Array(4 * 1024 * 1024)
  const pedidos: string[] = []
  const grande = (async (url: string) => {
    pedidos.push(url)
    return new Response(quatroMb as unknown as BodyInit, { status: 200, headers: { 'content-type': 'image/jpeg' } })
  }) as unknown as typeof fetch
  const unica = 'https://cdn.exemplo.com.br/enorme.jpg'
  const urls: string[] = []
  const result = await deliverInteractive(
    TARGET, INSTANCE, '5511999998888', carrossel(...Array.from({ length: 10 }, () => unica)), 'Corpo', 0, fetchCapturando(urls), DNS_CDN, grande,
  )
  assertEquals(pedidos.length, 1) // um download só: o dedupe por URL continua valendo...
  assertEquals(urls, ['https://evo.test/message/sendText/minhaInstancia']) // ...mas o corpo de 10 cópias (~56 M de caracteres) nunca é montado
  assertEquals(result.mediaGuardBlocked, true)
  assertEquals(String(result.degradedReason).includes('somam mais que o limite'), true)
})

Deno.test('deliverInteractive - orçamento de tempo do carrossel: passou de 20 s no total, os cartões que faltam não são baixados e a mensagem degrada para texto', async () => {
  // O relógio anda 26 s durante o 1º download (o worker morre aos 60 s e ainda falta o envio): o 2º cartão nem começa.
  const realNow = Date.now
  let deslocamento = 0
  Date.now = () => realNow() + deslocamento
  try {
    const pedidos: string[] = []
    const lento = (async (url: string) => {
      pedidos.push(url)
      deslocamento += 26_000
      return new Response(IMG as unknown as BodyInit, { status: 200 })
    }) as unknown as typeof fetch
    const dns = dnsPara({ 'a.exemplo.com.br': ['93.184.216.34'], 'b.exemplo.com.br': ['93.184.216.35'] })
    const urls: string[] = []
    const result = await deliverInteractive(
      TARGET, INSTANCE, '5511999998888', carrossel('https://a.exemplo.com.br/1.jpg', 'https://b.exemplo.com.br/2.jpg'), 'Corpo', 0, fetchCapturando(urls), dns, lento,
    )
    assertEquals(pedidos, ['https://a.exemplo.com.br/1.jpg'])
    assertEquals(urls, ['https://evo.test/message/sendText/minhaInstancia'])
    assertEquals(result.mediaGuardBlocked, true)
    assertEquals(String(result.degradedReason).includes('demorou demais'), true)
  } finally {
    Date.now = realNow
  }
})

Deno.test('deliverInteractive - imagem do NOSSO Storage segue direto à Evolution, sem baixar e sem entrar na soma de memória', async () => {
  const anterior = Deno.env.get('SUPABASE_PUBLIC_URL')
  Deno.env.set('SUPABASE_PUBLIC_URL', 'https://api.exemplo.com.br')
  try {
    const nossa = 'https://api.exemplo.com.br/storage/v1/object/sign/campaign-media/org/c.png?token=abc'
    const corpos: Record<string, unknown>[] = []
    const pedidos: string[] = []
    const dns = dnsPara({ 'api.exemplo.com.br': ['93.184.216.34'] })
    const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel(nossa), 'Corpo', 0, fetchEvo([], corpos), dns, fetchImagens(pedidos))
    assertEquals(result.degraded, false)
    assertEquals(pedidos, [])
    assertEquals(imagemDoCartao(corpos[0]), nossa)
  } finally {
    if (anterior === undefined) Deno.env.delete('SUPABASE_PUBLIC_URL')
    else Deno.env.set('SUPABASE_PUBLIC_URL', anterior)
  }
})

Deno.test('deliverInteractive - o endereço da imagem devolve JSON/HTML (não é imagem): degrada para texto com motivo claro', async () => {
  for (const tipo of ['application/json', 'text/html; charset=utf-8']) {
    const urls: string[] = []
    const servico = (async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': tipo } })) as unknown as typeof fetch
    const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel('https://cdn.exemplo.com.br/a.jpg'), 'Corpo', 0, fetchCapturando(urls), DNS_CDN, servico)
    assertEquals(urls, ['https://evo.test/message/sendText/minhaInstancia'], tipo)
    assertEquals(result.mediaGuardBlocked, true, tipo)
    assertEquals(String(result.degradedReason).includes('não é uma imagem'), true, tipo)
  }
})

Deno.test('deliverInteractive - imagem com porta fora de 80/443 degrada para texto sem baixar, e o motivo cita a porta', async () => {
  const urls: string[] = []
  const pedidos: string[] = []
  const result = await deliverInteractive(TARGET, INSTANCE, '5511999998888', carrossel('https://cdn.exemplo.com.br:8443/a.jpg'), 'Corpo', 0, fetchCapturando(urls), DNS_CDN, fetchImagens(pedidos))
  assertEquals(urls, ['https://evo.test/message/sendText/minhaInstancia'])
  assertEquals(pedidos, [])
  assertEquals(result.mediaGuardBlocked, true)
  assertEquals(String(result.degradedReason).includes('80 e 443'), true)
})

Deno.test('deliverInteractive - o texto de fallback só liga a pré-visualização de link quando toda URL do texto é pública', async () => {
  const comLink = (url: string): InteractiveMessage => ({
    v: 1,
    kind: 'carousel',
    // imagem interna: força a degradação para texto, e o texto de fallback carrega a URL do botão
    carousel: { cards: [{ body: 'Card', imageUrl: 'http://kong:8000/i.jpg', buttons: [{ kind: 'url', label: 'Ver', url }] }] },
  })
  const interno: Record<string, unknown>[] = []
  await deliverInteractive(TARGET, INSTANCE, '5511999998888', comLink('http://kong:8000/painel'), 'Corpo', 0, fetchEvo([], interno), DNS_CDN, fetchImagens([]))
  assertEquals(interno[0].linkPreview, false)

  const publico: Record<string, unknown>[] = []
  await deliverInteractive(TARGET, INSTANCE, '5511999998888', comLink('https://cdn.exemplo.com.br/promo'), 'Corpo', 0, fetchEvo([], publico), DNS_CDN, fetchImagens([]))
  assertEquals(publico[0].linkPreview, true)
})
