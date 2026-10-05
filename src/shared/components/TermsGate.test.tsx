import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

// TermsGate = modal BLOQUEANTE de aceite dos termos. O incidente de 2026-10-03 foi ele reaparecer "toda hora, ao recarregar e ao
// logar". A comparação de versão já é guardada por termsVersion.test.ts e pela migration 589; aqui ficam as outras causas possíveis
// de um modal indevido (perfil ainda não carregado) e o que o usuário vê e consegue fazer quando ele é legítimo.
// Mesmo padrão dos outros testes de componente do projeto: sem @testing-library — react-dom/client + act.

interface OrgState {
  loading: boolean
  termsAccepted: boolean
  profile: { accepted_terms_at: string | null } | null
}

let orgState: OrgState
const acceptTerms = vi.fn(async () => {})
const signOut = vi.fn(async () => {})

vi.mock('@/app/providers/OrgContext', () => ({
  useOrg: () => ({ ...orgState, acceptTerms }),
}))
vi.mock('@/app/providers/AuthContext', () => ({
  useAuth: () => ({ signOut }),
}))
vi.mock('@/shared/ui/Logo', () => ({ Logo: () => null }))
const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: toastError } }))

import { TermsGate } from './TermsGate'
import { TERMS_CHANGES } from '@/shared/lib/termsVersion'

let root: Root
let container: HTMLDivElement

function render() {
  act(() => root.render(<TermsGate />))
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  acceptTerms.mockClear()
  signOut.mockReset()
  signOut.mockImplementation(async () => {})
  toastError.mockClear()
  orgState = { loading: false, termsAccepted: false, profile: { accepted_terms_at: '2026-09-01T00:00:00Z' } }
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.style.overflow = ''
})

describe('TermsGate — quando NÃO deve aparecer (o sintoma do incidente)', () => {
  it('não aparece com o perfil ainda não carregado (contexto falhou/expirou): sem perfil não há o que aceitar', () => {
    orgState = { loading: false, termsAccepted: false, profile: null }
    render()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('não trava a rolagem da página quando o modal não aparece (perfil nulo)', () => {
    orgState = { loading: false, termsAccepted: false, profile: null }
    render()
    expect(document.body.style.overflow).toBe('')
  })

  it('não aparece enquanto carrega', () => {
    orgState = { loading: true, termsAccepted: false, profile: { accepted_terms_at: '2026-09-01T00:00:00Z' } }
    render()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('não aparece quando os termos vigentes já foram aceitos (recarregar, entrar de novo)', () => {
    orgState = { loading: false, termsAccepted: true, profile: { accepted_terms_at: '2026-10-05T00:00:00Z' } }
    render()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })
})

describe('TermsGate — troca de versão (quem já aceitou uma versão anterior)', () => {
  it('mostra o título de atualização e trava a rolagem', () => {
    render()
    expect(container.querySelector('#terms-gate-title')?.textContent).toBe('Nossos termos foram atualizados')
    expect(document.body.style.overflow).toBe('hidden')
  })

  it('lista TUDO que mudou nesta versão', () => {
    render()
    expect(TERMS_CHANGES.length).toBeGreaterThan(0)
    for (const item of TERMS_CHANGES) expect(container.textContent).toContain(item)
  })

  it('oferece saída a quem não concorda: e-mail e botão de sair', () => {
    render()
    const links = Array.from(container.querySelectorAll('a')).map(a => a.getAttribute('href'))
    expect(links).toContain('mailto:contato@vnone.com.br')
    const sair = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Sair da conta'))
    expect(sair).toBeTruthy()
  })

  it('não manda o cliente para /meus-dados: aquela página é o formulário público de titulares de leads e não toca na conta dele', () => {
    render()
    const links = Array.from(container.querySelectorAll('a')).map(a => a.getAttribute('href'))
    expect(links).not.toContain('/meus-dados')
    expect(container.textContent).not.toContain('dizpara.com/meus-dados')
  })

  it('"Sair da conta" encerra a sessão', () => {
    render()
    const sair = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Sair da conta')) as HTMLButtonElement
    act(() => sair.click())
    expect(signOut).toHaveBeenCalledTimes(1)
  })

  it('se "Sair da conta" falhar (rede), avisa o usuário em vez de ficar mudo', async () => {
    signOut.mockRejectedValueOnce(new Error('offline'))
    render()
    const sair = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Sair da conta')) as HTMLButtonElement
    await act(async () => { sair.click() })
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  it('o modal ROLA em tela baixa: o botão Aceitar nunca fica fora do alcance (celular 375x667, laptop com barra de favoritos)', () => {
    render()
    const overlay = container.querySelector('[role="dialog"]') as HTMLElement
    // Sem overflowY no overlay fixo, um card mais alto que a janela fica cortado em cima e embaixo e o usuário não chega no botão.
    expect(overlay.style.overflowY).toBe('auto')
    // margin:auto no card (e não align-items:center no overlay) centraliza quando cabe e deixa rolar até o topo quando não cabe.
    const card = overlay.firstElementChild as HTMLElement
    expect(card.style.margin).toBe('auto')
    expect(overlay.style.alignItems).not.toBe('center')
  })

  it('na troca de versão mostra só o "O que mudou" (os 3 destaques genéricos de boas-vindas somem, para o modal ser curto)', () => {
    render()
    expect(container.textContent).not.toContain('Seus dados são protegidos conforme a LGPD')
  })

  it('o texto não promete só cookies essenciais (a Política admite análise com consentimento) e diz o que é registrado no aceite', () => {
    render()
    expect(container.textContent).not.toContain('apenas cookies essenciais')
    expect(container.textContent).toContain('IP')
  })
})

describe('TermsGate — primeiro acesso (nunca aceitou nada)', () => {
  beforeEach(() => {
    orgState = { loading: false, termsAccepted: false, profile: { accepted_terms_at: null } }
  })

  it('mostra as boas-vindas, não a lista de mudanças', () => {
    render()
    expect(container.querySelector('#terms-gate-title')?.textContent).toBe('Bem-vindo à plataforma')
    expect(container.textContent).not.toContain(TERMS_CHANGES[0])
  })

  it('mostra os destaques de boas-vindas (LGPD, cookies, exclusão)', () => {
    render()
    expect(container.textContent).toContain('Seus dados são protegidos conforme a LGPD')
  })

  it('continua oferecendo a saída (quem não quer aceitar precisa conseguir sair)', () => {
    render()
    expect(Array.from(container.querySelectorAll('button')).some(b => b.textContent?.includes('Sair da conta'))).toBe(true)
  })
})
