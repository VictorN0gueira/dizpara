import { beforeEach, describe, expect, it, vi } from 'vitest'
import { API_DOC_SECTIONS } from '../../lib/apiAuthDocs'
import { ReferenceTab } from '../reference/ReferenceTab'
import { EXAMPLE_RESOURCE } from '../../lib/__tests__/testFixtures'
import { buttonByText, click, mount, page, typeInto } from './domTestUtils'

beforeEach(() => {
  // jsdom não implementa scrollIntoView.
  Element.prototype.scrollIntoView = vi.fn()
})

function navButton(label: string): HTMLButtonElement {
  const found = Array.from(page().querySelectorAll('nav button')).find((b) => b.textContent?.trim().startsWith(label))
  if (!found) throw new Error(`Item de navegação "${label}" não encontrado`)
  return found as HTMLButtonElement
}

describe('ReferenceTab: seções fixas', () => {
  it('abre na Visão geral e lista as 9 seções fixas na navegação', () => {
    mount(<ReferenceTab resources={[]} />)
    expect(page().querySelector('article h2')?.textContent).toBe('Visão geral')
    for (const section of API_DOC_SECTIONS) expect(navButton(section.title)).toBeDefined()
  })

  it('clicar em outra seção troca o conteúdo', () => {
    mount(<ReferenceTab resources={[]} />)
    click(navButton('Autenticação'))
    expect(page().querySelector('article h2')?.textContent).toBe('Autenticação')
    expect(page().textContent).toContain('Bearer Token') // aba Postman (padrão)
    click(Array.from(page().querySelectorAll('[role="tab"]')).find((t) => t.textContent === 'N8N') as HTMLElement)
    expect(page().textContent).toContain('Header Auth')
  })

  it('sem endpoints publicados mostra o aviso em vez de uma lista vazia', () => {
    mount(<ReferenceTab resources={[]} />)
    expect(page().textContent).toContain('está sendo publicada')
  })
})

describe('ReferenceTab: endpoints', () => {
  it('lista o recurso na barra lateral e, ao abrir, documenta cada endpoint', () => {
    mount(<ReferenceTab resources={[EXAMPLE_RESOURCE]} />)
    click(navButton('Leads'))
    expect(page().querySelector('h2')?.textContent).toBe('Leads')
    expect(page().querySelectorAll('article')).toHaveLength(3)
    const text = page().textContent ?? ''
    expect(text).toContain('Cria um lead manualmente')
    expect(text).toContain('leads:write')
    expect(text).toContain('Idempotency-Key obrigatório')
    expect(text).toContain('Sucesso: 201 Created')
  })

  it('mostra o limite de rate por plano da classe da rota', () => {
    mount(<ReferenceTab resources={[EXAMPLE_RESOURCE]} />)
    click(navButton('Leads'))
    const text = page().textContent ?? ''
    expect(text).toContain('Básico 30 · Starter 60 · Pro 300 · Business 1.000') // leitura
    expect(text).toContain('Básico 5 · Starter 10 · Pro 30 · Business 100') // envio
  })

  it('mostra a nota de cota e os erros do endpoint', () => {
    mount(<ReferenceTab resources={[EXAMPLE_RESOURCE]} />)
    click(navButton('Leads'))
    const text = page().textContent ?? ''
    expect(text).toContain('Consome cota do plano')
    expect(text).toContain('Conta 1 lead na base do plano.')
    expect(text).toContain('duplicate_lead')
  })

  it('oferece os exemplos em 3 abas (cURL, Postman, N8N) e troca ao clicar', () => {
    mount(<ReferenceTab resources={[EXAMPLE_RESOURCE]} />)
    click(navButton('Leads'))
    const tabs = Array.from(page().querySelectorAll('[role="tab"]')).map((t) => t.textContent)
    expect(tabs.slice(0, 3)).toEqual(['cURL', 'Postman', 'N8N'])
    expect(page().textContent).toContain("curl 'https://api.dizpara.com/v1/leads'")
    const postmanTab = Array.from(page().querySelectorAll('[role="tab"]')).find((t) => t.textContent === 'Postman') as HTMLElement
    click(postmanTab)
    expect(page().textContent).toContain('Authorization → Type: Bearer Token')
  })

  it('a resposta de exemplo aparece dentro do envelope {data, error, meta}', () => {
    mount(<ReferenceTab resources={[EXAMPLE_RESOURCE]} />)
    click(navButton('Leads'))
    const text = page().textContent ?? ''
    expect(text).toContain('"error": null')
    expect(text).toContain('"request_id"')
  })

  it('o token de mentira é o único que aparece nos exemplos', () => {
    mount(<ReferenceTab resources={[EXAMPLE_RESOURCE]} />)
    click(navButton('Leads'))
    expect(page().textContent).toContain('dzp_live_SEU_TOKEN')
    expect(page().textContent).not.toMatch(/dzp_live_[0-9a-f]{64}/)
  })
})

describe('ReferenceTab: busca', () => {
  function search(term: string) {
    typeInto(page().querySelector('#api-reference-search') as HTMLInputElement, term)
  }

  it('digitar mostra resultados e esconde a navegação normal', () => {
    mount(<ReferenceTab resources={[EXAMPLE_RESOURCE]} />)
    search('google')
    const results = page().querySelector('[aria-label="Resultados da busca"]')
    expect(results?.textContent).toContain('/leads/search')
    expect(page().textContent).not.toContain('Introdução')
  })

  it('sem resultado mostra a mensagem com o termo', () => {
    mount(<ReferenceTab resources={[EXAMPLE_RESOURCE]} />)
    search('xyzzy')
    expect(page().textContent).toContain('Nenhum resultado para "xyzzy"')
  })

  it('clicar num resultado abre o recurso, rola até o endpoint e limpa a busca', () => {
    mount(<ReferenceTab resources={[EXAMPLE_RESOURCE]} />)
    search('leads:capture')
    click(buttonByText(page(), '/leads/search'))
    expect(page().querySelector('h2')?.textContent).toBe('Leads')
    expect((page().querySelector('#api-reference-search') as HTMLInputElement).value).toBe('')
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
  })

  it('a busca também acha seções fixas', () => {
    mount(<ReferenceTab resources={[]} />)
    search('rate limit')
    expect(page().querySelector('[aria-label="Resultados da busca"]')?.textContent).toContain('Limites de uso e cotas')
  })
})

describe('ReferenceTab: ids de seção e de recurso são espaços separados', () => {
  // Bug real encontrado com o conteúdo de produção: a seção fixa "webhooks" e o recurso
  // "webhooks" tinham o MESMO id e a tela renderizava os dois ao mesmo tempo.
  const COLLIDING = { ...EXAMPLE_RESOURCE, id: 'webhooks', title: 'Webhooks de saída (gestão)' }

  it('abrir o recurso não renderiza também a seção de mesmo id', () => {
    mount(<ReferenceTab resources={[COLLIDING]} />)
    click(navButton('Webhooks de saída'))
    expect(page().querySelectorAll('article')).toHaveLength(EXAMPLE_RESOURCE.endpoints.length)
    expect(page().textContent).not.toContain('Eventos de saída, envelope')
  })

  it('abrir a seção não renderiza o recurso de mesmo id', () => {
    mount(<ReferenceTab resources={[COLLIDING]} />)
    click(navButton('Webhooks de saída'))
    click(Array.from(page().querySelectorAll('nav button')).find((b) => b.textContent?.trim() === 'Webhooks') as HTMLButtonElement)
    expect(page().querySelectorAll('article')).toHaveLength(1)
    expect(page().querySelector('article h2')?.textContent).toBe('Webhooks')
  })
})
