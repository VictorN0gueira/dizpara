// @vitest-environment node
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RESOURCE_DOCS } from '../reference'
import { buildOpenApiDocument, schemaForType } from '../openapi'

// docs/api/openapi.json é GERADO da referência tipada (a mesma da aba "Referência").
// Mudou a referência? Regenere com:
//   UPDATE_OPENAPI=1 pnpm exec vitest run src/features/api/lib/__tests__/openapi.test.ts

const OPENAPI_FILE = new URL('../../../../../../docs/api/openapi.json', import.meta.url)
const SNAPSHOT_FILE = new URL('../../../../../../docs/api/routes.snapshot.json', import.meta.url)
const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete']

const document = buildOpenApiDocument(RESOURCE_DOCS)
const generated = JSON.stringify(document, null, 2) + '\n'

interface Operation {
  operationId: string
  parameters?: { name: string; in: string; required: boolean }[]
  responses: Record<string, unknown>
}

function operations(): { path: string; method: string; op: Operation }[] {
  return Object.entries(document.paths).flatMap(([path, item]) =>
    Object.entries(item)
      .filter(([method]) => HTTP_METHODS.includes(method))
      .map(([method, op]) => ({ path, method, op: op as Operation })),
  )
}

function collectRefs(node: unknown, acc: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((item) => collectRefs(item, acc))
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') acc.push(value)
      else collectRefs(value, acc)
    }
  }
  return acc
}

describe('OpenAPI gerado da referência', () => {
  it('tem exatamente uma operação por rota do código (snapshot)', () => {
    const snapshot = JSON.parse(readFileSync(SNAPSHOT_FILE, 'utf-8')) as { method: string; path: string }[]
    // Compara pelo FORMATO do caminho ({} no lugar do nome do parâmetro): o gerador unifica
    // /forms/{id}/submissions e /forms/{slug}/submissions, que OpenAPI trata como o mesmo caminho.
    const shape = (path: string) => path.replace(/[:{][a-z][a-z0-9_]*\}?/g, '{}')
    const expected = snapshot.map((r) => `${r.method.toLowerCase()} ${shape(r.path)}`).sort()
    const actual = operations().map((o) => `${o.method} ${shape(o.path)}`).sort()
    expect(actual).toEqual(expected)
  })

  it('nenhum par de caminhos difere só pelo nome do parâmetro (inválido em OpenAPI)', () => {
    const shapes = Object.keys(document.paths).map((path) => path.replace(/\{[a-z][a-z0-9_]*\}/g, '{}'))
    expect(new Set(shapes).size).toBe(shapes.length)
  })

  it('operationId é único e todo {param} do caminho é um parâmetro de path obrigatório', () => {
    const ids = operations().map((o) => o.op.operationId)
    expect(new Set(ids).size).toBe(ids.length)
    for (const { path, op } of operations()) {
      const inPath = [...path.matchAll(/\{([a-z][a-z0-9_]*)\}/g)].map((m) => m[1]).sort()
      const declared = (op.parameters ?? []).filter((p) => p.in === 'path')
      expect(declared.map((p) => p.name).sort(), `${path} ${op.operationId}`).toEqual(inPath)
      for (const p of declared) expect(p.required).toBe(true)
    }
  })

  it('todo $ref aponta para um componente existente', () => {
    const components = document.components as Record<string, Record<string, unknown>>
    for (const ref of collectRefs(document)) {
      const [, , section, name] = ref.split('/')
      expect(components[section]?.[name], `$ref quebrado: ${ref}`).toBeDefined()
    }
  })

  it('declara a autenticação Bearer e a URL base de produção', () => {
    expect(document.security).toEqual([{ bearerAuth: [] }])
    expect(document.servers[0].url).toBe('https://api.dizpara.com/v1')
  })

  it('o arquivo docs/api/openapi.json commitado é idêntico ao gerado', () => {
    if (process.env.UPDATE_OPENAPI === '1') {
      writeFileSync(OPENAPI_FILE, generated, 'utf-8')
    }
    expect(existsSync(OPENAPI_FILE), 'docs/api/openapi.json não existe: rode com UPDATE_OPENAPI=1').toBe(true)
    const committed = readFileSync(OPENAPI_FILE, 'utf-8').replace(/\r\n/g, '\n')
    expect(committed, 'openapi.json desatualizado: rode com UPDATE_OPENAPI=1').toBe(generated)
  })
})

describe('schemaForType', () => {
  it.each([
    ['uuid', { type: 'string', format: 'uuid' }],
    ['integer', { type: 'integer' }],
    ['string[]', { type: 'array', items: { type: 'string' } }],
    ['uuid[]', { type: 'array', items: { type: 'string', format: 'uuid' } }],
    ['campaign | recurring', { type: 'string', enum: ['campaign', 'recurring'] }],
    ['string | null', { type: ['string', 'null'] }],
    ['integer | null', { type: ['integer', 'null'] }],
    ['coisa-estranha', {}],
  ])('"%s" vira o JSON Schema esperado', (type, schema) => {
    expect(schemaForType(type)).toEqual(schema)
  })
})
