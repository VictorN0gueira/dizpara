import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

// Aviso NÃO bloqueante do estado `notice` (vigência dos novos termos ainda não chegou). Mesmo padrão dos outros testes de componente.
interface OrgState { loading: boolean; termsState: 'ok' | 'notice' | 'blocking'; profile: { accepted_terms_at: string | null } | null }
let orgState: OrgState
vi.mock('@/app/providers/OrgContext', () => ({ useOrg: () => orgState }))

import { TermsNoticeBanner } from './TermsNoticeBanner'
import { formatTermsDate, TERMS_RELEASE } from '@/shared/lib/termsVersion'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  orgState = { loading: false, termsState: 'notice', profile: { accepted_terms_at: '2026-10-05T00:00:00Z' } }
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (onOpen = vi.fn()) => act(() => root.render(<TermsNoticeBanner onOpen={onOpen} />))

describe('TermsNoticeBanner', () => {
  it('aparece só no estado notice, com a data de vigência em Brasília', () => {
    render()
    expect(container.querySelector('[role="status"]')).not.toBeNull()
    expect(container.textContent).toContain(formatTermsDate(TERMS_RELEASE.effectiveAt))
  })

  it.each(['ok', 'blocking'] as const)('não aparece em %s', state => {
    orgState = { ...orgState, termsState: state }
    render()
    expect(container.querySelector('[role="status"]')).toBeNull()
  })

  it('não aparece enquanto carrega nem sem perfil', () => {
    orgState = { ...orgState, loading: true }
    render()
    expect(container.querySelector('[role="status"]')).toBeNull()
    orgState = { ...orgState, loading: false, profile: null }
    render()
    expect(container.querySelector('[role="status"]')).toBeNull()
  })

  it('"Ver o que mudou e aceitar" chama onOpen', () => {
    const onOpen = vi.fn()
    render(onOpen)
    const abrir = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Ver o que mudou')) as HTMLButtonElement
    act(() => abrir.click())
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('pode ser dispensado na sessão', () => {
    render()
    const fechar = container.querySelector('button[aria-label="Dispensar aviso"]') as HTMLButtonElement
    act(() => fechar.click())
    expect(container.querySelector('[role="status"]')).toBeNull()
  })
})
