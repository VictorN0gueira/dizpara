import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import ChangelogPage from './Changelog'
import { SITE_ENRICH_OPENS_AT } from '@/shared/lib/siteEnrichment'

// Os instantes do teste saem da constante que abre o recurso (não de um literal): se alguém remarcar SITE_ENRICH_OPENS_AT sem mexer na `date`
// da v1.13.0, "um segundo antes" já a mostraria e o teste quebra — a data da release fica presa à abertura do recurso.
const OPENS_MS = Date.parse(SITE_ENRICH_OPENS_AT)

// Changelog público: a entrada do enriquecimento pelo site (v1.13.0, 12/11/2026) nasce escrita, mas só aparece no dia da vigência dos novos
// Termos — o recurso só abre para os clientes nessa data. Aqui o teste vai pela PÁGINA (não só pelo helper): é o que prova que o filtro está
// ligado ao que o cliente vê. @testing-library/react não é dependência — monta via react-dom/client + act, como os outros testes de componente.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

async function renderPage() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <ChangelogPage />
      </MemoryRouter>,
    )
  })
}

const versions = () => Array.from(container.querySelectorAll('h2')).map((h) => h.textContent)

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  // Só o relógio (Date) é falso: act/await seguem com os timers reais.
  vi.useFakeTimers({ toFake: ['Date'] })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe('página /changelog', () => {
  it('um segundo antes da meia-noite de Brasília de 12/11/2026 a v1.13.0 NÃO aparece e a mais recente é a v1.12.2', async () => {
    vi.setSystemTime(new Date(OPENS_MS - 1000))
    await renderPage()

    expect(versions()).not.toContain('v1.13.0')
    expect(versions()[0]).toBe('v1.12.2')
    expect(container.textContent).not.toContain('Contatos direto do site do lead')
    expect(container.textContent?.match(/Mais recente/g)).toHaveLength(1)
  })

  it('na meia-noite de Brasília de 12/11/2026 a v1.13.0 aparece sozinha, em primeiro, com o dia certo e o selo "Mais recente"', async () => {
    vi.setSystemTime(new Date(OPENS_MS))
    await renderPage()

    expect(versions().slice(0, 2)).toEqual(['v1.13.0', 'v1.12.2'])
    expect(container.textContent).toContain('Contatos direto do site do lead')
    expect(container.textContent).toContain('12 de novembro de 2026')
    expect(container.textContent?.match(/Mais recente/g)).toHaveLength(1)
  })

  it('a data da release é o dia escrito, sem recuar um dia por causa do fuso', async () => {
    vi.setSystemTime(new Date('2026-11-12T12:00:00-03:00'))
    await renderPage()

    expect(container.textContent).toContain('3 de outubro de 2026')
    expect(container.textContent).toContain('23 de setembro de 2026')
  })
})
