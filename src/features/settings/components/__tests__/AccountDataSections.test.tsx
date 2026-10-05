import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

// Exportar e apagar os próprios dados (LGPD) — blocos extraídos de Settings.tsx na Fase A3c para a rota
// /conta funcionar com pagamento pendente ou conta suspensa. Mesmo padrão dos outros testes de componente:
// @testing-library/react não é dependência do projeto — monta via react-dom/client + act.

vi.mock('@/app/providers/OrgContext', () => ({
  useOrg: () => ({ org: { name: 'Padaria Teste' }, currentRole: 'owner' }),
}))
vi.mock('@/app/providers/AuthContext', () => ({
  useAuth: () => ({ signOut: vi.fn() }),
}))
vi.mock('@/shared/lib/supabase', () => ({
  supabase: { auth: { getSession: vi.fn(async () => ({ data: { session: null } })) } },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { DeleteAccountSection, LgpdExportSection } from '../AccountDataSections'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

// Setter nativo: atribuir el.value direto pula o rastreador de valor do React e o onChange nunca dispara.
function typeInto(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  act(() => {
    setter?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function deleteButton(): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Deletar minha conta'))
  if (!btn) throw new Error('botão "Deletar minha conta" não encontrado')
  return btn as HTMLButtonElement
}

describe('DeleteAccountSection', () => {
  it('começa com o botão de apagar desabilitado', () => {
    act(() => root.render(<DeleteAccountSection />))
    expect(deleteButton().disabled).toBe(true)
  })

  it('continua desabilitado só com o nome da organização, sem senha', () => {
    act(() => root.render(<DeleteAccountSection />))
    typeInto(container.querySelector('input[type="text"]') as HTMLInputElement, 'Padaria Teste')
    expect(deleteButton().disabled).toBe(true)
  })

  it('continua desabilitado com senha mas com o nome da organização errado', () => {
    act(() => root.render(<DeleteAccountSection />))
    typeInto(container.querySelector('input[type="text"]') as HTMLInputElement, 'Outra Padaria')
    typeInto(container.querySelector('input[type="password"]') as HTMLInputElement, 'senha-forte-123')
    expect(deleteButton().disabled).toBe(true)
  })

  it('habilita só com o nome exato da organização E uma senha', () => {
    act(() => root.render(<DeleteAccountSection />))
    typeInto(container.querySelector('input[type="text"]') as HTMLInputElement, 'Padaria Teste')
    typeInto(container.querySelector('input[type="password"]') as HTMLInputElement, 'senha-forte-123')
    expect(deleteButton().disabled).toBe(false)
  })
})

describe('LgpdExportSection', () => {
  it('mostra o botão de exportar os dados', () => {
    act(() => root.render(<LgpdExportSection />))
    const labels = Array.from(container.querySelectorAll('button')).map(b => b.textContent?.trim())
    expect(labels).toContain('Exportar meus dados')
  })
})
