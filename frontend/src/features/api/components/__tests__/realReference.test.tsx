import { beforeEach, describe, expect, it, vi } from 'vitest'
import { API_REFERENCE } from '../../lib/apiReference'
import { buildCurl, buildN8n, buildPostman, sampleFromEndpoint } from '../../lib/codeSamples'
import { ReferenceTab } from '../reference/ReferenceTab'
import { click, mount, page } from './domTestUtils'

// O conteúdo real da referência (lib/reference/*) passa pelo MESMO renderizador e
// pelos MESMOS geradores de exemplo da produção: qualquer forma de dado que
// quebre um deles aparece aqui, não só na tela de alguém.

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

const ENDPOINTS = API_REFERENCE.flatMap((resource) => resource.endpoints)

describe('referência real: geradores de exemplo', () => {
  it('há recursos e endpoints publicados', () => {
    expect(API_REFERENCE.length).toBeGreaterThan(0)
    expect(ENDPOINTS.length).toBeGreaterThan(0)
  })

  it('todo endpoint gera cURL, Postman e N8N sem lançar, com o token de mentira', () => {
    for (const endpoint of ENDPOINTS) {
      const request = sampleFromEndpoint(endpoint)
      const curl = buildCurl(request)
      const postman = buildPostman(request)
      const n8n = buildN8n(request)
      expect(curl, endpoint.id).toContain('Authorization: Bearer dzp_live_SEU_TOKEN')
      expect(curl.split('\n')[0], endpoint.id).toContain(endpoint.method === 'GET' ? "curl 'https://api.dizpara.com/v1" : `-X ${endpoint.method} 'https://api.dizpara.com/v1`)
      expect(postman, endpoint.id).toContain(`Método: ${endpoint.method}`)
      expect(() => JSON.parse(n8n.nodeJson), endpoint.id).not.toThrow()
      for (const text of [curl, postman, n8n.steps, n8n.nodeJson]) {
        expect(text, endpoint.id).not.toMatch(/dzp_live_[0-9a-f]{64}/)
      }
    }
  })

  it('na linha da URL do cURL nunca sobra :param nem chaves (o curl interpretaria {} como globbing)', () => {
    for (const endpoint of ENDPOINTS) {
      const urlLine = buildCurl(sampleFromEndpoint(endpoint)).split('\n')[0]
      expect(urlLine, endpoint.id).not.toMatch(/\/:[a-z]/)
      expect(urlLine, endpoint.id).not.toMatch(/[{}]/)
    }
  })

  it('ids dos endpoints são únicos (são âncoras da página)', () => {
    const ids = ENDPOINTS.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('referência real: renderização', () => {
  it('abrir cada recurso renderiza um artigo por endpoint', () => {
    mount(<ReferenceTab />)
    for (const resource of API_REFERENCE) {
      const button = Array.from(page().querySelectorAll('nav button')).find((b) => b.textContent?.trim().startsWith(resource.title))
      expect(button, resource.title).toBeDefined()
      click(button as HTMLButtonElement)
      expect(page().querySelectorAll('article'), resource.title).toHaveLength(resource.endpoints.length)
    }
  })

  it('abrir um endpoint pelo item da barra lateral rola até a âncora dele', () => {
    mount(<ReferenceTab />)
    const first = API_REFERENCE[0]
    const resourceButton = Array.from(page().querySelectorAll('nav button')).find((b) => b.textContent?.trim().startsWith(first.title))
    click(resourceButton as HTMLButtonElement)
    const endpointButton = Array.from(page().querySelectorAll('nav li li button')).find((b) => b.textContent?.includes(first.endpoints[0].path))
    expect(endpointButton).toBeDefined()
    click(endpointButton as HTMLButtonElement)
    expect(document.getElementById(first.endpoints[0].id)).not.toBeNull()
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
  })
})
