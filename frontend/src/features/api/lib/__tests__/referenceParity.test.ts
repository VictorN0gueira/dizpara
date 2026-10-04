// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RESOURCE_DOCS } from '../reference'
import type { ApiEndpointDoc } from '../apiReference.types'

// Paridade rota <-> documentação. A VERDADE é o código das rotas
// (supabase/functions/_shared/api/routes/*); docs/api/routes.snapshot.json é a
// foto dele (mantida em dia por um teste Deno). Esta suíte exige que a referência
// (aba "Referência" + OpenAPI) descreva EXATAMENTE as mesmas rotas, com o mesmo
// escopo, classe de rate limit, idempotência e resumo -- e que os exemplos sejam
// coerentes com os parâmetros documentados e nunca tragam um segredo real.

interface SnapshotRoute {
  method: string
  path: string
  scope: string | null
  rateClass: string
  idempotency: string
  summary: string
}

const snapshot: SnapshotRoute[] = JSON.parse(
  readFileSync(new URL('../../../../../../docs/api/routes.snapshot.json', import.meta.url), 'utf-8'),
)

const docEndpoints: ApiEndpointDoc[] = RESOURCE_DOCS.flatMap((r) => r.endpoints)
const key = (e: { method: string; path: string }) => `${e.method} ${e.path}`
const byKey = new Map(docEndpoints.map((e) => [key(e), e]))

describe('referência da API ↔ rotas do código', () => {
  it('toda rota do código está documentada (e só uma vez)', () => {
    const missing = snapshot.filter((r) => !byKey.has(key(r))).map(key)
    expect(missing).toEqual([])
    expect(docEndpoints.length).toBe(new Set(docEndpoints.map(key)).size)
  })

  it('nenhuma documentação descreve uma rota que não existe', () => {
    const real = new Set(snapshot.map(key))
    expect(docEndpoints.filter((e) => !real.has(key(e))).map(key)).toEqual([])
  })

  it.each(snapshot.map((r) => [key(r), r] as const))('%s: escopo, classe, idempotência e resumo batem', (_name, route) => {
    const doc = byKey.get(key(route))
    expect(doc, `sem documentação para ${key(route)}`).toBeDefined()
    expect(doc!.scope).toBe(route.scope)
    expect(doc!.rateClass).toBe(route.rateClass)
    expect(doc!.idempotency).toBe(route.idempotency)
    expect(doc!.summary).toBe(route.summary)
  })
})

describe('qualidade de cada endpoint documentado', () => {
  it('ids únicos e estáveis (kebab-case)', () => {
    const ids = docEndpoints.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  })

  it.each(docEndpoints.map((e) => [key(e), e] as const))('%s: estrutura coerente', (_name, e) => {
    expect([200, 201, 202]).toContain(e.successStatus)
    expect(e.description.trim().length).toBeGreaterThan(20)
    expect(e.responseExample).toBeDefined()

    // todo :param do caminho está documentado como parâmetro de path, e vice-versa
    const pathParams = [...e.path.matchAll(/:([a-z][a-z0-9_]*)/g)].map((m) => m[1]).sort()
    const documented = e.params.filter((p) => p.in === 'path').map((p) => p.name).sort()
    expect(documented).toEqual(pathParams)
    for (const p of e.params.filter((q) => q.in === 'path')) expect(p.required).toBe(true)

    // nomes de parâmetro únicos dentro do mesmo local
    const seen = new Set(e.params.map((p) => `${p.in}:${p.name}`))
    expect(seen.size).toBe(e.params.length)
    for (const p of e.params) expect(p.description.trim().length).toBeGreaterThan(3)

    // Idempotency-Key documentada como header quando a rota a aceita/exige
    const idem = e.params.find((p) => p.in === 'header' && p.name.toLowerCase() === 'idempotency-key')
    if (e.idempotency === 'required') expect(idem?.required).toBe(true)
    if (e.idempotency === 'optional') expect(idem).toBeDefined()
    if (e.idempotency === 'none') expect(idem).toBeUndefined()

    // todo erro tem código estável e status de erro
    for (const err of e.errors) {
      expect(err.status).toBeGreaterThanOrEqual(400)
      expect(err.code).toMatch(/^[a-z_]+$/)
      expect(err.when.trim().length).toBeGreaterThan(3)
    }

    // exemplo de requisição: só chaves documentadas como parâmetro de corpo
    const bodyParams = new Set(e.params.filter((p) => p.in === 'body').map((p) => p.name))
    if (e.requestExample && typeof e.requestExample === 'object' && !Array.isArray(e.requestExample)) {
      for (const k of Object.keys(e.requestExample as Record<string, unknown>)) {
        expect(bodyParams.has(k), `"${k}" está no requestExample mas não é um parâmetro de corpo documentado`).toBe(true)
      }
    }
    // rota com parâmetros de corpo obrigatórios precisa de exemplo de requisição
    if (e.params.some((p) => p.in === 'body' && p.required)) expect(e.requestExample).toBeDefined()
  })

  it('rotas que gastam cota explicam o custo (quotaNote)', () => {
    for (const k of ['POST /leads/search', 'POST /campaigns/:id/dispatch']) {
      expect(byKey.get(k)?.quotaNote, `${k} sem quotaNote`).toBeTruthy()
    }
  })

  it('nenhum exemplo contém um segredo real (token dzp_live_ com 64 hex, whsec_ com 64 hex, JWT)', () => {
    const all = JSON.stringify(RESOURCE_DOCS)
    expect(all).not.toMatch(/dzp_live_[0-9a-f]{64}/)
    expect(all).not.toMatch(/whsec_[0-9a-f]{64}/)
    expect(all).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./)
  })
})
