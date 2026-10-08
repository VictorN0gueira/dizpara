import { describe, expect, it, vi } from 'vitest'
import {
  DizParaApiError,
  buildRequest,
  collectPages,
  compact,
  idempotencyKey,
  joinUrl,
  normalizeBaseUrl,
  retryDelayMs,
  safeId,
  splitList,
  unwrapEnvelope,
} from './api'

// Lógica pura do nó DizPara para N8N: monta a requisição de cada operação a partir dos parâmetros do nó, valida a entrada ANTES de
// chamar a rede e traduz o envelope da API. Contrato: docs/api/ (envelope { data, error, meta }, cursor, Idempotency-Key).

describe('normalizeBaseUrl', () => {
  it('só https, sem credenciais, sem barra no fim', () => {
    expect(normalizeBaseUrl('https://api.dizpara.com/v1')).toBe('https://api.dizpara.com/v1')
    expect(normalizeBaseUrl('  https://api.dizpara.com/v1/  ')).toBe('https://api.dizpara.com/v1')
  })
  it('recusa http (o token viajaria em texto puro), credenciais, esquemas estranhos e lixo', () => {
    for (const bad of ['http://api.dizpara.com/v1', 'ftp://x.com', 'javascript:alert(1)', 'api.dizpara.com', '', '   ']) {
      expect(() => normalizeBaseUrl(bad), bad).toThrow(/https/i)
    }
    expect(() => normalizeBaseUrl('https://user:pass@api.dizpara.com/v1')).toThrow(/usuário e senha/i)
  })
  it('recusa query e fragmento na base (iriam parar no meio das rotas)', () => {
    expect(() => normalizeBaseUrl('https://api.dizpara.com/v1?x=1')).toThrow()
    expect(() => normalizeBaseUrl('https://api.dizpara.com/v1#a')).toThrow()
  })
})

describe('joinUrl / safeId', () => {
  it('junta base e rota sem barra duplicada', () => {
    expect(joinUrl('https://api.dizpara.com/v1', '/leads')).toBe('https://api.dizpara.com/v1/leads')
    expect(joinUrl('https://api.dizpara.com/v1', 'leads')).toBe('https://api.dizpara.com/v1/leads')
  })
  it('id só com letras, números, hífen e sublinhado (nada de ../ nem barra no caminho)', () => {
    expect(safeId('b3a9d2f4-1c7e-4e58-8b0a-6d2f9e41a7c3', 'ID do lead')).toBe('b3a9d2f4-1c7e-4e58-8b0a-6d2f9e41a7c3')
    for (const bad of ['', '  ', '../me', 'a/b', 'a?b=1', 'a#b', 'a b', 'a\nb', undefined, null, 42, 'x'.repeat(65)]) {
      expect(() => safeId(bad, 'ID do lead'), String(bad)).toThrow(/ID do lead/)
    }
  })
})

describe('splitList / compact', () => {
  it('lista separada por vírgula: apara, remove vazios e repetidos, aceita array', () => {
    expect(splitList(' vip, olinda ,,vip')).toEqual(['vip', 'olinda'])
    expect(splitList(['a', ' b ', ''])).toEqual(['a', 'b'])
    expect(splitList(undefined)).toEqual([])
    expect(splitList('')).toEqual([])
  })
  it('compact tira undefined, null, "" e array vazio, mas mantém 0 e false', () => {
    expect(compact({ a: 1, b: '', c: null, d: undefined, e: [], f: 0, g: false, h: 'x' })).toEqual({ a: 1, f: 0, g: false, h: 'x' })
  })
})

describe('buildRequest — conta e leads', () => {
  it('account.get', () => {
    expect(buildRequest('account', 'get', {})).toMatchObject({ method: 'GET', path: '/me' })
  })

  it('lead.getAll: filtros viram query só quando preenchidos; é paginado', () => {
    const spec = buildRequest('lead', 'getAll', { filters: { status: 'novo', tag: '', q: 'padaria', created_after: '2026-10-01T00:00:00Z' } })
    expect(spec).toMatchObject({ method: 'GET', path: '/leads', paginated: true })
    expect(spec.qs).toEqual({ status: 'novo', q: 'padaria', created_after: '2026-10-01T00:00:00Z' })
  })

  it('lead.get / lead.delete usam o id validado', () => {
    expect(buildRequest('lead', 'get', { leadId: 'abc-123' })).toMatchObject({ method: 'GET', path: '/leads/abc-123' })
    expect(buildRequest('lead', 'delete', { leadId: 'abc-123' })).toMatchObject({ method: 'DELETE', path: '/leads/abc-123' })
    expect(() => buildRequest('lead', 'get', { leadId: '../me' })).toThrow()
    expect(() => buildRequest('lead', 'delete', { leadId: '' })).toThrow(/ID do lead/)
  })

  it('lead.create: nome obrigatório; tags em lista; custom_fields JSON; rating número; vazios fora do corpo', () => {
    const spec = buildRequest('lead', 'create', {
      name: ' Padaria Trigo ',
      fields: { email: 'a@b.com', phone: '', tags: 'vip, olinda', custom_fields: '{"origem":"n8n"}', rating: '4.5', city: 'Olinda' },
    })
    // aceita Idempotency-Key opcional: com ela, o "Retry on Fail" do N8N após um 5xx que já gravou o lead não duplica nem gasta outra vaga
    expect(spec).toMatchObject({ method: 'POST', path: '/leads', idempotent: true })
    expect(spec.body).toEqual({ name: 'Padaria Trigo', email: 'a@b.com', tags: ['vip', 'olinda'], custom_fields: { origem: 'n8n' }, rating: 4.5, city: 'Olinda' })
    expect(() => buildRequest('lead', 'create', { name: '   ', fields: {} })).toThrow(/nome/i)
    expect(() => buildRequest('lead', 'create', { name: 'x', fields: { custom_fields: '{quebrado' } })).toThrow(/campos personalizados/i)
    expect(() => buildRequest('lead', 'create', { name: 'x', fields: { custom_fields: '[1,2]' } })).toThrow(/objeto/i)
    expect(() => buildRequest('lead', 'create', { name: 'x', fields: { rating: 'abc' } })).toThrow(/nota|avalia/i)
  })

  it('lead.update: PATCH só com os campos enviados; sem nenhum campo é erro (não manda corpo vazio)', () => {
    const spec = buildRequest('lead', 'update', { leadId: 'l1', fields: { notes: 'ligar amanhã', status: '' } })
    expect(spec).toMatchObject({ method: 'PATCH', path: '/leads/l1', body: { notes: 'ligar amanhã' } })
    expect(() => buildRequest('lead', 'update', { leadId: 'l1', fields: {} })).toThrow(/pelo menos um campo/i)
  })

  it('lead.moveStage e lead.addTags', () => {
    expect(buildRequest('lead', 'moveStage', { leadId: 'l1', status: 'qualificado' })).toMatchObject({ method: 'PUT', path: '/leads/l1/stage', body: { status: 'qualificado' } })
    expect(() => buildRequest('lead', 'moveStage', { leadId: 'l1', status: ' ' })).toThrow(/etapa/i)
    expect(buildRequest('lead', 'addTags', { leadId: 'l1', tags: 'vip, quente' })).toMatchObject({ method: 'POST', path: '/leads/l1/tags', body: { tags: ['vip', 'quente'] } })
    expect(() => buildRequest('lead', 'addTags', { leadId: 'l1', tags: ',,' })).toThrow(/tag/i)
  })
})

describe('buildRequest — busca no Google Maps e campanhas (gastam cota)', () => {
  it('leadSearch.search: query e location obrigatórios, max_results limitado a 1–500, exige Idempotency-Key', () => {
    const spec = buildRequest('leadSearch', 'search', { query: 'Dentista', location: 'Recife - PE', maxResults: 5 })
    expect(spec).toMatchObject({ method: 'POST', path: '/leads/search', idempotent: true, body: { query: 'Dentista', location: 'Recife - PE', max_results: 5 } })
    expect(buildRequest('leadSearch', 'search', { query: 'a b', location: 'x y' }).body).toEqual({ query: 'a b', location: 'x y' })
    expect(() => buildRequest('leadSearch', 'search', { query: '', location: 'Recife' })).toThrow(/o que buscar/i)
    expect(() => buildRequest('leadSearch', 'search', { query: 'Dentista', location: '' })).toThrow(/onde buscar/i)
    expect(() => buildRequest('leadSearch', 'search', { query: 'Dentista', location: 'Recife', maxResults: 0 })).toThrow(/1 e 500/)
    expect(() => buildRequest('leadSearch', 'search', { query: 'Dentista', location: 'Recife', maxResults: 501 })).toThrow(/1 e 500/)
    expect(() => buildRequest('leadSearch', 'search', { query: 'Dentista', location: 'Recife', maxResults: 1.5 })).toThrow(/1 e 500/)
  })

  it('campaign.getAll (paginado) / dispatch (idempotente) / pause / resume', () => {
    expect(buildRequest('campaign', 'getAll', { filters: { status: 'pausada', channel: '' } })).toMatchObject({ method: 'GET', path: '/campaigns', paginated: true, qs: { status: 'pausada' } })
    expect(buildRequest('campaign', 'dispatch', { campaignId: 'c1' })).toMatchObject({ method: 'POST', path: '/campaigns/c1/dispatch', idempotent: true })
    expect(buildRequest('campaign', 'pause', { campaignId: 'c1' })).toMatchObject({ method: 'POST', path: '/campaigns/c1/pause' })
    expect(buildRequest('campaign', 'pause', { campaignId: 'c1' }).idempotent).toBeFalsy()
    expect(buildRequest('campaign', 'resume', { campaignId: 'c1' })).toMatchObject({ method: 'POST', path: '/campaigns/c1/resume' })
    expect(() => buildRequest('campaign', 'dispatch', { campaignId: '' })).toThrow(/ID da campanha/)
  })

  it('operação ou recurso desconhecido falha com mensagem clara (nada de chamar rota inventada)', () => {
    expect(() => buildRequest('lead', 'explodir', {})).toThrow(/não suportada/i)
    expect(() => buildRequest('webhook', 'get', {})).toThrow(/não suportada/i)
  })
})

describe('unwrapEnvelope', () => {
  it('devolve data e meta do envelope de sucesso', () => {
    expect(unwrapEnvelope({ data: { id: 'l1' }, error: null, meta: { request_id: 'req_1' } })).toEqual({ data: { id: 'l1' }, meta: { request_id: 'req_1' } })
  })
  it('erro da API vira DizParaApiError com código, mensagem, request_id e detalhes', () => {
    try {
      unwrapEnvelope({ data: null, error: { code: 'quota_exceeded', message: 'Cota esgotada.', details: [{ field: 'x' }] }, meta: { request_id: 'req_9' } }, 402)
      throw new Error('deveria lançar')
    } catch (e) {
      expect(e).toBeInstanceOf(DizParaApiError)
      const err = e as DizParaApiError
      expect(err.code).toBe('quota_exceeded')
      expect(err.status).toBe(402)
      expect(err.requestId).toBe('req_9')
      expect(err.message).toContain('Cota esgotada.')
      expect(err.message).toContain('req_9')
    }
  })
  it('resposta fora do envelope (ex.: HTML do Cloudflare num 502) vira erro claro, nunca "sucesso" vazio', () => {
    expect(() => unwrapEnvelope('<html>bad gateway</html>', 502)).toThrow(/resposta inesperada/i)
    expect(() => unwrapEnvelope(null)).toThrow(/resposta inesperada/i)
    expect(() => unwrapEnvelope({ foo: 1 })).toThrow(/resposta inesperada/i)
  })
  it('status 5xx sem envelope sugere tentar de novo; 202 "processing" não é erro', () => {
    expect(() => unwrapEnvelope('x', 503)).toThrow(/tente novamente|de novo/i)
    expect(unwrapEnvelope({ data: { status: 'processing', message: 'continua em segundo plano' }, error: null, meta: {} }, 202).data).toMatchObject({ status: 'processing' })
  })
})

describe('idempotencyKey', () => {
  const base = { executionId: '12345', nodeId: 'a1b2c3d4-0000-0000-0000-000000000000', itemIndex: 0, operation: 'search' }
  it('é ESTÁVEL: o mesmo item da mesma execução gera a mesma chave (retry do N8N não cobra cota de novo)', () => {
    expect(idempotencyKey(base)).toBe(idempotencyKey({ ...base }))
  })
  it('muda com a execução, o item e a operação (duas buscas diferentes nunca colidem)', () => {
    const k = idempotencyKey(base)
    expect(idempotencyKey({ ...base, executionId: '12346' })).not.toBe(k)
    expect(idempotencyKey({ ...base, itemIndex: 1 })).not.toBe(k)
    expect(idempotencyKey({ ...base, operation: 'dispatch' })).not.toBe(k)
  })
  it('Loop Over Items: o mesmo nó roda de novo na MESMA execução com itemIndex 0; o runIndex separa as passadas (sem 422 nem resposta velha)', () => {
    const first = idempotencyKey({ ...base, runIndex: 0 })
    expect(idempotencyKey({ ...base, runIndex: 1 })).not.toBe(first)
    // retry da MESMA passada continua com a mesma chave (não cobra a cota de novo)
    expect(idempotencyKey({ ...base, runIndex: 1 })).toBe(idempotencyKey({ ...base, runIndex: 1 }))
    expect(idempotencyKey({ ...base, runIndex: 1 })).toMatch(/^[A-Za-z0-9_\-:.]{1,255}$/)
  })
  it('só caracteres aceitos pela API (1–255 de A-Za-z0-9_-:.) mesmo com id esquisito', () => {
    const k = idempotencyKey({ ...base, executionId: 'a b/c?d', nodeId: 'ção' })
    expect(k).toMatch(/^[A-Za-z0-9_\-:.]{1,255}$/)
  })
  it('chave manual do usuário vence, mas é validada', () => {
    expect(idempotencyKey({ ...base, override: 'minha-chave-1' })).toBe('minha-chave-1')
    expect(() => idempotencyKey({ ...base, override: 'com espaço' })).toThrow(/Idempotency-Key/)
    expect(() => idempotencyKey({ ...base, override: 'x'.repeat(256) })).toThrow(/Idempotency-Key/)
  })
  it('sem executionId (execução manual de teste) ainda gera chave válida e diferente a cada chamada', () => {
    const a = idempotencyKey({ ...base, executionId: undefined })
    const b = idempotencyKey({ ...base, executionId: undefined })
    expect(a).toMatch(/^[A-Za-z0-9_\-:.]{1,255}$/)
    expect(a).not.toBe(b)
  })
})

// 429 = a API NÃO processou a requisição (limite de uso), então repetir é seguro; 5xx pode ter processado (campanha disparada, cota gasta)
// e por isso NÃO se repete aqui — quem decide é o "Retry on Fail" do N8N, que reenvia a MESMA Idempotency-Key.
describe('retryDelayMs (429 + Retry-After)', () => {
  it('só espera/repete em 429; qualquer outro status devolve null', () => {
    for (const status of [200, 201, 202, 400, 401, 402, 403, 404, 409, 422, 500, 502, 503]) {
      expect(retryDelayMs(status, { 'retry-after': '3' }, 0), String(status)).toBeNull()
    }
    expect(retryDelayMs(429, { 'retry-after': '3' }, 0)).toBe(3000)
  })
  it('respeita o Retry-After em segundos, em qualquer caixa da chave e como número ou texto', () => {
    expect(retryDelayMs(429, { 'retry-after': '7' }, 0)).toBe(7000)
    expect(retryDelayMs(429, { 'Retry-After': '7' }, 0)).toBe(7000)
    expect(retryDelayMs(429, { 'retry-after': 12 }, 0)).toBe(12000)
    expect(retryDelayMs(429, { 'retry-after': ['9'] }, 0)).toBe(9000)
  })
  it('espera pelo menos 1 s mesmo que a API diga 0 (não martelar)', () => {
    expect(retryDelayMs(429, { 'retry-after': '0' }, 0)).toBe(1000)
  })
  it('sem Retry-After (ou ilegível) usa recuo exponencial: 5 s, 10 s, 20 s', () => {
    expect(retryDelayMs(429, {}, 0)).toBe(5000)
    expect(retryDelayMs(429, undefined, 1)).toBe(10000)
    expect(retryDelayMs(429, { 'retry-after': 'abc' }, 2)).toBe(20000)
  })
  it('desiste (null) depois de 3 tentativas e quando a API pede mais do que o teto de 60 s', () => {
    expect(retryDelayMs(429, { 'retry-after': '1' }, 3)).toBeNull()
    expect(retryDelayMs(429, { 'retry-after': '90' }, 0)).toBeNull()
    expect(retryDelayMs(429, { 'retry-after': '60' }, 0)).toBe(60000)
  })
})

describe('collectPages (paginação por cursor)', () => {
  const page = (items: unknown[], hasMore: boolean, next: string | null) => ({ items, hasMore, nextCursor: next })

  it('returnAll percorre até has_more = false, na ordem', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(page([1, 2], true, 'c1'))
      .mockResolvedValueOnce(page([3], true, 'c2'))
      .mockResolvedValueOnce(page([4], false, null))
    expect(await collectPages(fetchPage, { returnAll: true, limit: 50 })).toEqual([1, 2, 3, 4])
    expect(fetchPage.mock.calls.map((c) => c[0])).toEqual([undefined, 'c1', 'c2'])
  })
  it('com limite: pede páginas de no máximo min(limite restante, 200) e corta no limite', async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce(page(Array.from({ length: 200 }, (_, i) => i), true, 'c1'))
      .mockResolvedValueOnce(page(Array.from({ length: 200 }, (_, i) => 200 + i), true, 'c2'))
    const out = await collectPages(fetchPage, { returnAll: false, limit: 250 })
    expect(out).toHaveLength(250)
    expect(fetchPage.mock.calls.map((c) => c[1])).toEqual([200, 50])
    expect(out[249]).toBe(249)
  })
  it('limite menor que uma página: uma chamada só, com o tamanho certo', async () => {
    const fetchPage = vi.fn().mockResolvedValueOnce(page([1, 2, 3], true, 'c1'))
    expect(await collectPages(fetchPage, { returnAll: false, limit: 3 })).toEqual([1, 2, 3])
    expect(fetchPage).toHaveBeenCalledTimes(1)
    expect(fetchPage.mock.calls[0][1]).toBe(3)
  })
  it('para quando a API diz has_more mas devolve o MESMO cursor (laço infinito)', async () => {
    const fetchPage = vi.fn().mockResolvedValue(page([1], true, 'repetido'))
    await expect(collectPages(fetchPage, { returnAll: true, limit: 50 })).rejects.toThrow(/cursor/i)
    expect(fetchPage.mock.calls.length).toBeLessThanOrEqual(3)
  })
  it('para quando has_more = true mas não vem cursor', async () => {
    const fetchPage = vi.fn().mockResolvedValue(page([1], true, null))
    await expect(collectPages(fetchPage, { returnAll: true, limit: 50 })).rejects.toThrow(/cursor/i)
  })
  it('teto de segurança de páginas no returnAll', async () => {
    let n = 0
    const fetchPage = vi.fn().mockImplementation(async () => page([n], true, `c${++n}`))
    await expect(collectPages(fetchPage, { returnAll: true, limit: 50 }, { maxPages: 5 })).rejects.toThrow(/páginas/i)
    expect(fetchPage).toHaveBeenCalledTimes(5)
  })
  it('limite inválido (0, negativo, não inteiro) é erro, não "traz tudo"', async () => {
    const fetchPage = vi.fn()
    for (const limit of [0, -1, 1.5, Number.NaN]) {
      await expect(collectPages(fetchPage, { returnAll: false, limit }), String(limit)).rejects.toThrow(/limite/i)
    }
    expect(fetchPage).not.toHaveBeenCalled()
  })
})
