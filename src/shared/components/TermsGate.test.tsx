import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

// TermsGate = modal BLOQUEANTE de aceite dos termos. O incidente de 2026-10-03 foi ele reaparecer "toda hora, ao recarregar e ao
// logar". A comparação de versão já é guardada por termsVersion.test.ts e pela migration 589; aqui ficam as outras causas possíveis
// de um modal indevido (perfil ainda não carregado) e o que o usuário vê e consegue fazer quando ele é legítimo.
// Mesmo padrão dos outros testes de componente do projeto: sem @testing-library — react-dom/client + act.

interface OrgState {
  loading: boolean
  termsState: 'ok' | 'notice' | 'blocking'
  profile: { accepted_terms_at: string | null; terms_version?: string | null } | null
}

let orgState: OrgState
// Versão MAIS ANTIGA possível com aceite real: vê todos os itens de "O que mudou" (a lista cheia, para testar o recolher/expandir).
const OLD_VERSION = '2026-09-accept'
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
import { formatTermsDate, TERMS_CHANGES, TERMS_CHANGES_COLLAPSED_COUNT, TERMS_RELEASE, TERMS_VERSION, termsChangesForDisplay } from '@/shared/lib/termsVersion'

let root: Root
let container: HTMLDivElement

function render() {
  act(() => root.render(<TermsGate />))
}

function seeAllButton(): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find(b => /Ver todas as mudanças|Mostrar menos/.test(b.textContent ?? ''))
}

function visibleChangeTexts(): string[] {
  return TERMS_CHANGES.filter(c => container.textContent?.includes(c.text)).map(c => c.text)
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  acceptTerms.mockClear()
  signOut.mockReset()
  signOut.mockImplementation(async () => {})
  toastError.mockClear()
  orgState = { loading: false, termsState: 'blocking', profile: { accepted_terms_at: '2026-09-01T00:00:00Z', terms_version: OLD_VERSION } }
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.style.overflow = ''
})

describe('TermsGate — quando NÃO deve aparecer (o sintoma do incidente)', () => {
  it('não aparece com o perfil ainda não carregado (contexto falhou/expirou): sem perfil não há o que aceitar', () => {
    orgState = { loading: false, termsState: 'blocking', profile: null }
    render()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('não trava a rolagem da página quando o modal não aparece (perfil nulo)', () => {
    orgState = { loading: false, termsState: 'blocking', profile: null }
    render()
    expect(document.body.style.overflow).toBe('')
  })

  it('não aparece enquanto carrega', () => {
    orgState = { loading: true, termsState: 'blocking', profile: { accepted_terms_at: '2026-09-01T00:00:00Z' } }
    render()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('não aparece quando os termos vigentes já foram aceitos (recarregar, entrar de novo)', () => {
    orgState = { loading: false, termsState: 'ok', profile: { accepted_terms_at: '2026-10-05T00:00:00Z' } }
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

  it('lista TUDO que mudou depois da versão aceita, a um clique em "Ver todas as mudanças"', () => {
    render()
    expect(TERMS_CHANGES.length).toBeGreaterThan(TERMS_CHANGES_COLLAPSED_COUNT)
    act(() => seeAllButton()!.click())
    for (const item of TERMS_CHANGES) expect(container.textContent).toContain(item.text)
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
    orgState = { loading: false, termsState: 'blocking', profile: { accepted_terms_at: null } }
  })

  it('mostra as boas-vindas, não a lista de mudanças', () => {
    render()
    expect(container.querySelector('#terms-gate-title')?.textContent).toBe('Bem-vindo à plataforma')
    expect(container.textContent).not.toContain(TERMS_CHANGES[0].text)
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

describe('TermsGate — "O que mudou" curto (o modal passava da tela e cortava o botão Aceitar, 2026-10-07)', () => {
  it('quem aceitou a versão ANTERIOR vê só o que é novo, sem botão de "ver mais"', () => {
    const previous = '2026-10c-accept'
    orgState = { loading: false, termsState: 'blocking', profile: { accepted_terms_at: '2026-10-05T00:00:00Z', terms_version: previous } }
    render()
    const novos = TERMS_CHANGES.filter(c => c.since > previous)
    expect(novos.length).toBeGreaterThan(0)
    expect(visibleChangeTexts()).toEqual(novos.map(c => c.text))
    expect(seeAllButton()).toBeUndefined()
  })

  it('quem aceitou uma versão antiga vê só os 3 primeiros itens, com o botão "Ver todas as mudanças (N)" recolhido', () => {
    render()
    const esperados = termsChangesForDisplay(OLD_VERSION).slice(0, TERMS_CHANGES_COLLAPSED_COUNT).map(c => c.text)
    expect([...visibleChangeTexts()].sort()).toEqual([...esperados].sort())
    const botao = seeAllButton()!
    expect(botao.textContent).toContain(`Ver todas as mudanças (${TERMS_CHANGES.length})`)
    expect(botao.getAttribute('aria-expanded')).toBe('false')
    expect(botao.type).toBe('button')
  })

  it('expandir mostra todos e vira "Mostrar menos"; clicar de novo recolhe', () => {
    render()
    act(() => seeAllButton()!.click())
    expect(visibleChangeTexts()).toHaveLength(TERMS_CHANGES.length)
    expect(seeAllButton()!.textContent).toContain('Mostrar menos')
    expect(seeAllButton()!.getAttribute('aria-expanded')).toBe('true')
    act(() => seeAllButton()!.click())
    expect(visibleChangeTexts()).toHaveLength(TERMS_CHANGES_COLLAPSED_COUNT)
    expect(seeAllButton()!.getAttribute('aria-expanded')).toBe('false')
  })

  it('o botão aponta para a lista que controla (aria-controls) e o texto escondido NÃO fica no DOM', () => {
    render()
    const controls = seeAllButton()!.getAttribute('aria-controls')!
    expect(controls).toBeTruthy()
    expect(container.querySelector(`#${controls}`)?.tagName).toBe('UL')
    for (const escondido of termsChangesForDisplay(OLD_VERSION).slice(TERMS_CHANGES_COLLAPSED_COUNT)) {
      expect(container.textContent).not.toContain(escondido.text)
    }
  })

  it('perfil sem versão reconhecível (backfill) vê TODOS os itens disponíveis, nada some por engano', () => {
    orgState = { loading: false, termsState: 'blocking', profile: { accepted_terms_at: '2026-05-01T00:00:00Z', terms_version: '2026-05' } }
    render()
    act(() => seeAllButton()!.click())
    expect(visibleChangeTexts()).toHaveLength(TERMS_CHANGES.length)
  })

  it('o item da versão atual está sempre entre os que aparecem para quem aceitou a anterior', () => {
    orgState = { loading: false, termsState: 'blocking', profile: { accepted_terms_at: '2026-10-05T00:00:00Z', terms_version: '2026-10c-accept' } }
    render()
    expect(TERMS_CHANGES.filter(c => c.since === TERMS_VERSION).every(c => container.textContent?.includes(c.text))).toBe(true)
  })

  it('rodapé compacto: "Não concorda?" e "Sair da conta" ficam no mesmo parágrafo (não em 2 blocos empilhados)', () => {
    render()
    const sair = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Sair da conta')) as HTMLButtonElement
    const paragrafo = sair.closest('p')
    expect(paragrafo?.textContent).toContain('Não concorda?')
    expect(paragrafo?.querySelector('a[href="mailto:contato@vnone.com.br"]')).toBeTruthy()
  })
})

describe('TermsGate — a nova coleta de dado nunca fica atrás de "Ver todas as mudanças" (parecer jurídico 07/10/2026, item 4.8)', () => {
  it('quem aceitou uma versão ANTIGA vê os itens da versão atual logo de início, sem expandir', () => {
    render() // perfil na versão antiga (OLD_VERSION): lista cheia, recolhida
    for (const item of TERMS_CHANGES.filter(c => c.since === TERMS_VERSION)) {
      expect(container.textContent).toContain(item.text)
    }
    expect(seeAllButton()!.getAttribute('aria-expanded')).toBe('false')
  })

  it('o item da versão atual é o PRIMEIRO da lista', () => {
    render()
    const primeiro = container.querySelector('#terms-gate-changes li')?.textContent
    expect(primeiro).toBe(termsChangesForDisplay(OLD_VERSION)[0].text)
    expect(TERMS_CHANGES.find(c => c.text === primeiro)?.since).toBe(TERMS_VERSION)
  })
})

function renderWith(props: { optionalOpen?: boolean; onCloseOptional?: () => void }) {
  act(() => root.render(<TermsGate {...props} />))
}

describe('TermsGate — aviso não bloqueante (estado notice, modo optional)', () => {
  beforeEach(() => {
    orgState = { loading: false, termsState: 'notice', profile: { accepted_terms_at: '2026-10-05T00:00:00Z', terms_version: '2026-10c-accept' } }
  })

  it('em notice, sem o usuário abrir, NÃO aparece nada', () => {
    render()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(document.body.style.overflow).toBe('')
  })

  it('aberto pelo usuário: mostra o mesmo conteúdo, SEM travar a rolagem da página', () => {
    renderWith({ optionalOpen: true, onCloseOptional: vi.fn() })
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.body.style.overflow).toBe('')
    expect(container.querySelector('#terms-gate-title')?.textContent).toBe('Nossos termos serão atualizados')
    expect(container.textContent).toContain(formatTermsDate(TERMS_RELEASE.effectiveAt))
    // No aviso o usuário JÁ está dentro da plataforma: o botão não promete "entrar" (só o modal bloqueante diz isso).
    const rotulos = Array.from(container.querySelectorAll('button')).map(b => b.textContent ?? '')
    expect(rotulos.some(t => t.includes('Aceitar os novos termos'))).toBe(true)
    expect(rotulos.some(t => t.includes('Aceitar e entrar'))).toBe(false)
  })

  it('"Decidir depois" fecha o aviso', () => {
    const onClose = vi.fn()
    renderWith({ optionalOpen: true, onCloseOptional: onClose })
    const depois = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Decidir depois')) as HTMLButtonElement
    act(() => depois.click())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape fecha o aviso opcional', () => {
    const onClose = vi.fn()
    renderWith({ optionalOpen: true, onCloseOptional: onClose })
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('em ok, abrir não faz nada (nada a aceitar)', () => {
    orgState = { loading: false, termsState: 'ok', profile: { accepted_terms_at: '2026-10-07T00:00:00Z', terms_version: '2026-10d-accept' } }
    renderWith({ optionalOpen: true, onCloseOptional: vi.fn() })
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })
})

describe('TermsGate — modo blocking continua EXATAMENTE como antes (Review Focus 5)', () => {
  it('trava a rolagem e IGNORA o Escape, mesmo se alguém passar optionalOpen', () => {
    const onClose = vi.fn()
    orgState = { loading: false, termsState: 'blocking', profile: { accepted_terms_at: '2026-09-01T00:00:00Z', terms_version: OLD_VERSION } }
    renderWith({ optionalOpen: true, onCloseOptional: onClose })
    expect(document.body.style.overflow).toBe('hidden')
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(onClose).not.toHaveBeenCalled()
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    expect(Array.from(container.querySelectorAll('button')).some(b => b.textContent?.includes('Decidir depois'))).toBe(false)
  })
})
