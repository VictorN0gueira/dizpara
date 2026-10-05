// Testes do LeadCardBadges — selo 🚫 (descadastrado) ou ⏸️ (pausado) nos cards do Kanban.
// Importa só o componente puro; não depende de providers.

import { describe, it, expect, afterEach } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import { LeadCardBadges } from './LeadCardBadges'

let root: Root | null = null
let container: HTMLDivElement | null = null

function render(ui: React.ReactElement) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root!.render(ui))
  return container
}

afterEach(() => {
  if (root) act(() => root!.unmount())
  if (container) container.remove()
  root = null
  container = null
})

describe('LeadCardBadges', () => {
  it('mostra 🚫 vermelho quando unsubscribed_whatsapp=true', () => {
    const c = render(<LeadCardBadges unsubscribed_whatsapp unsubscribed_email={false} contact_pause_at={null} />)
    const badge = c.querySelector('[data-testid="lead-badge-unsubscribed"]')
    expect(badge).not.toBeNull()
    expect(badge!.getAttribute('title')?.toLowerCase()).toContain('descadastrad')
  })

  it('mostra 🚫 quando unsubscribed_email=true (sem WhatsApp descadastrado)', () => {
    const c = render(<LeadCardBadges unsubscribed_whatsapp={false} unsubscribed_email contact_pause_at={null} />)
    expect(c.querySelector('[data-testid="lead-badge-unsubscribed"]')).not.toBeNull()
  })

  it('mostra ⏸️ laranja quando contact_pause_at presente E nenhum descadastro', () => {
    const c = render(<LeadCardBadges unsubscribed_whatsapp={false} unsubscribed_email={false} contact_pause_at="2026-10-05T13:00:00Z" />)
    const paused = c.querySelector('[data-testid="lead-badge-paused"]')
    expect(paused).not.toBeNull()
    expect(c.querySelector('[data-testid="lead-badge-unsubscribed"]')).toBeNull()
  })

  it('🚫 vence ⏸️: descadastrado + pausado → só mostra 🚫', () => {
    const c = render(<LeadCardBadges unsubscribed_whatsapp unsubscribed_email={false} contact_pause_at="2026-10-05T13:00:00Z" />)
    expect(c.querySelector('[data-testid="lead-badge-unsubscribed"]')).not.toBeNull()
    expect(c.querySelector('[data-testid="lead-badge-paused"]')).toBeNull()
  })

  it('lead limpo: nada aparece', () => {
    const c = render(<LeadCardBadges unsubscribed_whatsapp={false} unsubscribed_email={false} contact_pause_at={null} />)
    expect(c.querySelector('[data-testid^="lead-badge-"]')).toBeNull()
  })

  it('título do 🚫 cita QUAL canal (whatsapp vs e-mail)', () => {
    const c1 = render(<LeadCardBadges unsubscribed_whatsapp unsubscribed_email={false} contact_pause_at={null} />)
    expect(c1.querySelector('[data-testid="lead-badge-unsubscribed"]')!.getAttribute('title')?.toLowerCase()).toContain('whatsapp')

    const c2d = document.createElement('div')
    document.body.appendChild(c2d)
    const r2 = createRoot(c2d)
    act(() => r2.render(<LeadCardBadges unsubscribed_whatsapp={false} unsubscribed_email contact_pause_at={null} />))
    expect(c2d.querySelector('[data-testid="lead-badge-unsubscribed"]')!.getAttribute('title')?.toLowerCase()).toContain('e-mail')
    act(() => r2.unmount())
    c2d.remove()
  })
})
