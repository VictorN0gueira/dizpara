import { describe, expect, it } from 'vitest'
import { API_DOC_SECTIONS } from '../apiAuthDocs'
import type { DocBlock } from '../apiDocs.types'
import { buildResponseEnvelope, findEndpoint } from '../apiReference'
import { normalizeText, searchReference } from '../referenceSearch'
import { EXAMPLE_RESOURCE } from './testFixtures'

const RESOURCES = [EXAMPLE_RESOURCE]

describe('searchReference', () => {
  it('busca vazia ou só espaços não devolve nada', () => {
    expect(searchReference('', API_DOC_SECTIONS, RESOURCES)).toEqual([])
    expect(searchReference('   ', API_DOC_SECTIONS, RESOURCES)).toEqual([])
  })

  it('acha endpoints pelo caminho, sem diferenciar caixa', () => {
    const hits = searchReference('/LEADS/search', [], RESOURCES)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ kind: 'endpoint', id: 'leads-capture', method: 'POST', path: '/leads/search' })
  })

  it('acha pelo escopo exigido', () => {
    const hits = searchReference('leads:write', [], RESOURCES)
    expect(hits.map((h) => h.id)).toEqual(['leads-create'])
  })

  it('acha pelo resumo, ignorando acentos', () => {
    expect(searchReference('google maps', [], RESOURCES).map((h) => h.id)).toEqual(['leads-capture'])
    expect(searchReference('organizacao', [], RESOURCES).map((h) => h.id)).toEqual(['leads-list'])
  })

  it('todos os termos precisam casar (AND)', () => {
    expect(searchReference('leads criar', [], RESOURCES)).toEqual([])
    expect(searchReference('post leads', [], RESOURCES).map((h) => h.id)).toEqual(['leads-create', 'leads-capture'])
  })

  it('acha seções fixas pelo título e por palavras-chave', () => {
    expect(searchReference('autenticacao', API_DOC_SECTIONS, []).map((h) => h.id)).toContain('autenticacao')
    expect(searchReference('idempotency-key', API_DOC_SECTIONS, []).map((h) => h.id)).toContain('idempotencia')
    expect(searchReference('hmac', API_DOC_SECTIONS, []).map((h) => h.id)).toContain('webhooks')
  })

  it('normalizeText tira acento e caixa', () => {
    expect(normalizeText('  Autenticação  ')).toBe('autenticacao')
  })
})

describe('findEndpoint', () => {
  it('devolve o endpoint e o recurso dono', () => {
    const found = findEndpoint(RESOURCES, 'leads-create')
    expect(found?.endpoint.method).toBe('POST')
    expect(found?.resource.id).toBe('leads')
  })

  it('id inexistente devolve null', () => {
    expect(findEndpoint(RESOURCES, 'nada')).toBeNull()
  })
})

describe('buildResponseEnvelope', () => {
  it('embrulha o valor de data no envelope padrão', () => {
    const envelope = buildResponseEnvelope({ id: 'x' })
    expect(envelope).toMatchObject({ data: { id: 'x' }, error: null })
    expect((envelope.meta as { request_id: string }).request_id).toMatch(/^req_/)
  })

  it('lista de itens também vira data', () => {
    expect(buildResponseEnvelope([1, 2]).data).toEqual([1, 2])
  })

  it('respeita um envelope completo já escrito pelo autor (sem duplicar)', () => {
    const complete = { data: { id: 'x' }, error: null, meta: { request_id: 'req_1', has_more: false } }
    expect(buildResponseEnvelope(complete)).toBe(complete)
  })
})

function* allBlocks(blocks: readonly DocBlock[]): Generator<DocBlock> {
  for (const block of blocks) {
    yield block
    if (block.type === 'tabs') for (const tab of block.tabs) yield* allBlocks(tab.blocks)
  }
}

describe('seções fixas da referência', () => {
  it('cobrem os 10 temas pedidos, na ordem (9 originais + MCP, 2026-10-21)', () => {
    expect(API_DOC_SECTIONS.map((s) => s.id)).toEqual([
      'visao-geral', 'autenticacao', 'formato-de-resposta', 'paginacao', 'limites-e-cotas',
      'idempotencia', 'codigos-de-erro', 'webhooks', 'mcp', 'boas-praticas-de-seguranca',
    ])
  })

  it('ids são únicos e todas têm título, resumo e conteúdo', () => {
    expect(new Set(API_DOC_SECTIONS.map((s) => s.id)).size).toBe(API_DOC_SECTIONS.length)
    for (const section of API_DOC_SECTIONS) {
      expect(section.title).not.toBe('')
      expect(section.summary).not.toBe('')
      expect(section.blocks.length).toBeGreaterThan(0)
    }
  })

  it('toda linha de tabela tem o mesmo número de colunas do cabeçalho', () => {
    for (const section of API_DOC_SECTIONS) {
      for (const block of allBlocks(section.blocks)) {
        if (block.type !== 'table') continue
        for (const row of block.rows) expect(row, `${section.id}: ${row[0]}`).toHaveLength(block.headers.length)
      }
    }
  })

  it('nenhum exemplo traz um token real (só o placeholder)', () => {
    const everything = JSON.stringify(API_DOC_SECTIONS)
    expect(everything).not.toMatch(/dzp_live_[0-9a-f]{64}/)
    expect(everything).not.toMatch(/whsec_[0-9a-f]{64}/)
  })

  it('a seção de limites mostra os números do plano (30/60/300/1000 de leitura)', () => {
    const limits = API_DOC_SECTIONS.find((s) => s.id === 'limites-e-cotas')!
    const tables = limits.blocks.filter((b): b is Extract<DocBlock, { type: 'table' }> => b.type === 'table')
    const rate = tables[0]
    expect(rate.rows[0].slice(1)).toEqual(['30 / min', '60 / min', '300 / min', '1.000 / min'])
    expect(rate.rows[3].slice(1)).toEqual(['60 / min', '120 / min', '600 / min', '2.000 / min'])
  })

  it('autenticação explica o Header Auth do N8N e o Bearer Token do Postman', () => {
    const text = JSON.stringify(API_DOC_SECTIONS.find((s) => s.id === 'autenticacao'))
    expect(text).toContain('Header Auth')
    expect(text).toContain('Bearer Token')
    expect(text).toContain('Make a request')
  })

  it('o ID da organização é descrito como referência, fora da autenticação', () => {
    const text = JSON.stringify(API_DOC_SECTIONS.find((s) => s.id === 'autenticacao'))
    expect(text).toContain('não faz parte da autenticação')
  })

  it('webhooks documenta assinatura, tolerância de 5 minutos, 6 tentativas e 30 falhas', () => {
    const text = JSON.stringify(API_DOC_SECTIONS.find((s) => s.id === 'webhooks'))
    expect(text).toContain('X-DizPara-Signature')
    expect(text).toContain('5 minutos')
    expect(text).toContain('6 tentativas')
    expect(text).toContain('30 falhas')
  })
})
