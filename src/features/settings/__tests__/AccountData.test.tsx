import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'

// Rota /conta (Fase A3c, 2026-10-04): exportar e apagar os próprios dados (LGPD) mesmo com pagamento
// pendente ou conta suspensa. @testing-library/react não é dependência do projeto — monta via
// react-dom/client + act, como os outros testes de componente.

type OrgState = {
  org: { name: string; suspended_at: string | null }
  currentRole: 'owner' | 'admin' | 'member'
  needsPlan: boolean
  isOverdue: boolean
  canAccessBilling: boolean
}

const orgState = vi.hoisted(() => ({
  value: { org: { name: 'Padaria Teste', suspended_at: null }, currentRole: 'owner', needsPlan: false, isOverdue: false, canAccessBilling: true } as OrgState,
}))

// A página decide o link de Cobrança por hasPermission('can_access_billing'), como o PermissionRoute da rota.
vi.mock('@/app/providers/OrgContext', () => ({
  useOrg: () => ({ ...orgState.value, hasPermission: () => orgState.value.canAccessBilling }),
}))
vi.mock('@/app/providers/AuthContext', () => ({ useAuth: () => ({ signOut: vi.fn() }) }))
vi.mock('@/shared/lib/supabase', () => ({
  supabase: { auth: { getSession: vi.fn(async () => ({ data: { session: null } })) } },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import AccountDataPage from '../AccountData'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  orgState.value = { org: { name: 'Padaria Teste', suspended_at: null }, currentRole: 'owner', needsPlan: false, isOverdue: false, canAccessBilling: true }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function renderPage() {
  act(() => root.render(<MemoryRouter><AccountDataPage /></MemoryRouter>))
}

const buttonLabels = () => Array.from(container.querySelectorAll('button')).map(b => b.textContent?.trim())
const billingLink = () => Array.from(container.querySelectorAll('a')).find(a => a.getAttribute('href') === '/billing')

describe('AccountDataPage (/conta)', () => {
  it('mostra o título e o botão de exportar para qualquer membro', () => {
    orgState.value.currentRole = 'member'
    renderPage()
    expect(container.textContent).toContain('Meus dados')
    expect(buttonLabels()).toContain('Exportar meus dados')
  })

  it('só o dono vê a zona de risco para apagar a conta', () => {
    renderPage()
    expect(buttonLabels()).toContain('Deletar minha conta')

    act(() => root.unmount())
    root = createRoot(container)
    orgState.value.currentRole = 'member'
    renderPage()
    expect(buttonLabels()).not.toContain('Deletar minha conta')
  })

  it('com pagamento pendente oferece o caminho de volta para Planos & Faturamento', () => {
    orgState.value.isOverdue = true
    renderPage()
    expect(billingLink()?.textContent).toContain('Planos & Faturamento')
  })

  it('sem plano também oferece o caminho de volta para Planos & Faturamento', () => {
    orgState.value.needsPlan = true
    renderPage()
    expect(billingLink()?.textContent).toContain('Planos & Faturamento')
  })

  it('membro sem permissão de cobrança não recebe o link de Planos & Faturamento (a rota o devolveria ao laço); é orientado a falar com o responsável', () => {
    orgState.value.isOverdue = true
    orgState.value.canAccessBilling = false
    renderPage()
    expect(billingLink()).toBeUndefined()
    expect(container.textContent).toContain('responsável pela conta')
  })

  it('conta suspensa não oferece o link de cobrança (ele só levaria de volta à tela de suspensão)', () => {
    orgState.value.org.suspended_at = '2026-10-01T00:00:00.000Z'
    renderPage()
    expect(billingLink()).toBeUndefined()
    expect(buttonLabels()).toContain('Exportar meus dados')
  })

  it('org em dia não mostra o aviso de acesso restrito', () => {
    renderPage()
    expect(container.textContent).not.toContain('continua disponível mesmo com pagamento pendente')
  })
})
