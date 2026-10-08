import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import BotPage, { BOT_CONTACT_EMAIL, BOT_ROBOTS_SNIPPET, BOT_USER_AGENT } from './Bot'

// Página pública que o User-Agent do robô (DizParaBot) aponta. O dono de um site chega aqui para entender o que o robô faz e como pedir
// para NÃO ser lido: o texto precisa nomear o robô, dar o trecho de robots.txt que funciona e um canal de contato.
// @testing-library/react não é dependência do projeto — monta via react-dom/client + act, como os outros testes de componente.

// act() exige este flag no ambiente (o React 18 avisa quando falta).
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

async function renderPage() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <BotPage />
      </MemoryRouter>,
    )
  })
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('página /bot (DizParaBot)', () => {
  it('nomeia o robô (título) e mostra o User-Agent exato que ele envia', async () => {
    await renderPage()
    const h1 = container.querySelector('h1')
    expect(h1?.textContent).toContain('DizParaBot')
    expect(BOT_USER_AGENT).toBe('DizParaBot/1.0 (+https://dizpara.com/bot)')
    expect(container.textContent).toContain(BOT_USER_AGENT)
  })

  it('mostra o trecho de robots.txt que bloqueia o robô', async () => {
    await renderPage()
    expect(BOT_ROBOTS_SNIPPET).toBe('User-agent: DizParaBot\nDisallow: /')
    const pre = Array.from(container.querySelectorAll('pre')).map((p) => p.textContent)
    expect(pre).toContain(BOT_ROBOTS_SNIPPET)
  })

  it('dá um canal de contato e o caminho de titulares (/meus-dados)', async () => {
    await renderPage()
    expect(container.querySelector(`a[href="mailto:${BOT_CONTACT_EMAIL}"]`)).not.toBeNull()
    expect(container.querySelector('a[href="/meus-dados"]')).not.toBeNull()
  })

  it('declara o que NÃO faz: não guarda o conteúdo das páginas e respeita o robots.txt', async () => {
    await renderPage()
    const text = container.textContent ?? ''
    expect(text).toMatch(/não guardamos o conteúdo das páginas/i)
    expect(text).toMatch(/respeitamos o robots\.txt/i)
  })

  it('não promete nada que o robô não cumpre: limites reais (1 página por segundo, até 2 páginas de contato, 1 leitura a cada 30 dias)', async () => {
    await renderPage()
    const text = container.textContent ?? ''
    expect(text).toMatch(/uma página por segundo/i)
    expect(text).toMatch(/até duas páginas/i)
    expect(text).toMatch(/30 dias/)
  })
})
