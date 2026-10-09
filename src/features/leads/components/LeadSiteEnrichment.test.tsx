import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// Bloco "Enriquecer pelo site" do modal do lead: links de rede social (só https canônico), selo de origem do e-mail (vem do lead do PAI, que
// o Realtime mantém fresco), última leitura, o botão (só com recurso liberado + permissão + lead com site + dados carregados) e o fluxo de
// espera depois do pedido (polling, desfecho real, timeout, troca de lead). @testing-library/react não é dependência do projeto — monta via
// react-dom/client + act, como os outros testes de componente.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type LeadSiteRow = {
  instagram_url: string | null; facebook_url: string | null; linkedin_url: string | null; whatsapp_link: string | null
  site_enriched_at: string | null; site_enriched_result: string | null
}
const EMPTY_ROW: LeadSiteRow = {
  instagram_url: null, facebook_url: null, linkedin_url: null, whatsapp_link: null,
  site_enriched_at: null, site_enriched_result: null,
}

let status: { enabled: boolean; can_enrich: boolean; quota_limit?: number; quota_used?: number } | undefined
let row: LeadSiteRow | null
let loadRow: () => Promise<{ data: LeadSiteRow | null; error: null }>
const requestSiteEnrichment = vi.fn()
const toast = { success: vi.fn(), info: vi.fn(), error: vi.fn() }

vi.mock('@/shared/hooks/useSiteEnrichStatus', () => ({
  SITE_ENRICH_STATUS_KEY: 'site-enrich-status',
  useSiteEnrichStatus: () => ({ data: status }),
}))
vi.mock('@/shared/lib/siteEnrichmentApi', () => ({ requestSiteEnrichment: (...args: unknown[]) => requestSiteEnrichment(...args) }))
vi.mock('@/shared/lib/supabase', () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => loadRow() }) }) }) },
}))
vi.mock('sonner', () => ({ toast: { success: (m: string) => toast.success(m), info: (m: string) => toast.info(m), error: (m: string) => toast.error(m) } }))

import { SITE_ENRICH_WAIT_MAX_MS } from '@/shared/lib/siteEnrichment'
import { LeadSiteEnrichment } from './LeadSiteEnrichment'

let container: HTMLDivElement
let root: Root
let qc: QueryClient

interface LeadProps { id?: string; website?: string | null; email?: string | null; email_source?: 'website' | 'manual' | null }

function tree(props: LeadProps = {}, timing: { pollMs?: number; waitMaxMs?: number } = {}) {
  const lead = {
    id: props.id ?? 'lead-1',
    website: props.website === undefined ? 'https://loja.com.br' : props.website,
    email: props.email ?? null,
    email_source: props.email_source ?? null,
  }
  return (
    <QueryClientProvider client={qc}>
      <LeadSiteEnrichment lead={lead} {...timing} />
    </QueryClientProvider>
  )
}

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

async function renderBlock(props: LeadProps = {}, timing: { pollMs?: number; waitMaxMs?: number } = {}) {
  // desmonta o render anterior: o observer da consulta fica preso ao QueryClient com que nasceu, e o teste troca de cliente a cada chamada
  await act(async () => { root.render(null) })
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => { root.render(tree(props, timing)) })
  await settle() // a consulta do lead resolve em microtarefas encadeadas (React Query + promessa do mock): esvazia antes de afirmar
}

async function until(cond: () => boolean, ms = 1500) {
  const end = Date.now() + ms
  while (!cond() && Date.now() < end) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)) })
}

const button = () => Array.from(container.querySelectorAll('button')).find((b) => /enriquecer pelo site|lendo o site/i.test(b.textContent ?? '')) as HTMLButtonElement | undefined
const hrefs = () => Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href'))

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  status = { enabled: true, can_enrich: true, quota_limit: 900, quota_used: 12 }
  row = { ...EMPTY_ROW }
  loadRow = () => Promise.resolve({ data: row, error: null })
  requestSiteEnrichment.mockReset()
  toast.success.mockReset(); toast.info.mockReset(); toast.error.mockReset()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('botão "Enriquecer pelo site"', () => {
  it('aparece com o recurso liberado, a permissão e um lead com site, e mostra a cota em TEXTO visível (não só em title)', async () => {
    await renderBlock()
    expect(button()).toBeTruthy()
    expect(container.textContent).toContain('12 de 900')
  })

  it('some quando o recurso não está liberado, sem permissão, sem site ou sem estado carregado', async () => {
    status = { enabled: false, can_enrich: true }
    await renderBlock()
    expect(button()).toBeUndefined()
    status = { enabled: true, can_enrich: false }
    await renderBlock()
    expect(button()).toBeUndefined()
    status = { enabled: true, can_enrich: true }
    await renderBlock({ website: null })
    expect(button()).toBeUndefined()
    await renderBlock({ website: '   ' })
    expect(button()).toBeUndefined()
    status = undefined
    await renderBlock()
    expect(button()).toBeUndefined()
  })

  it('fica desabilitado enquanto os dados do lead não chegaram (o baseline da espera sairia errado)', async () => {
    loadRow = () => new Promise(() => {}) // consulta que nunca resolve
    await renderBlock()
    expect(button()).toBeTruthy()
    expect(button()?.disabled).toBe(true)
    await act(async () => { button()?.click() })
    expect(requestSiteEnrichment).not.toHaveBeenCalled()
  })

  it('clique pede só o lead aberto, mostra o texto do servidor traduzido e entra em "Lendo o site…" (desabilitado, com aria-busy e região de status)', async () => {
    requestSiteEnrichment.mockResolvedValueOnce({ ok: true, enqueued: 1, quota_limit: 900, quota_used: 13 })
    await renderBlock()
    await act(async () => { button()?.click() })
    expect(requestSiteEnrichment).toHaveBeenCalledWith(['lead-1'])
    expect(toast.success).toHaveBeenCalledTimes(1)
    expect(toast.success.mock.calls[0][0]).toContain('1 lead entrou na fila')
    expect(button()?.textContent).toContain('Lendo o site')
    expect(button()?.disabled).toBe(true)
    expect(button()?.getAttribute('aria-busy')).toBe('true')
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(/lendo o site do lead/i)
  })

  it('recusa do servidor vira erro em português e o botão continua disponível', async () => {
    requestSiteEnrichment.mockResolvedValueOnce({ ok: false, error: 'rate_limited' })
    await renderBlock()
    await act(async () => { button()?.click() })
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error.mock.calls[0][0]).toMatch(/aguarde/i)
    expect(button()?.disabled).toBe(false)
  })

  it('nenhum lead elegível: aviso informativo, não erro, e NÃO entra em espera', async () => {
    requestSiteEnrichment.mockResolvedValueOnce({ ok: true, enqueued: 0 })
    await renderBlock()
    await act(async () => { button()?.click() })
    expect(toast.info).toHaveBeenCalledTimes(1)
    expect(toast.error).not.toHaveBeenCalled()
    expect(button()?.textContent).toContain('Enriquecer pelo site')
    expect(button()?.disabled).toBe(false)
  })
})

describe('espera pelo resultado (polling)', () => {
  const FAST = { pollMs: 20, waitMaxMs: 400 }

  async function requestAndWait() {
    requestSiteEnrichment.mockResolvedValueOnce({ ok: true, enqueued: 1 })
    await act(async () => { button()?.click() })
    toast.success.mockReset() // descarta o toast "entrou na fila" do clique: o que interessa aqui é o do DESFECHO
    toast.info.mockReset()
  }

  it('leitura que ACHOU contato: toast de sucesso, botão volta e o link novo aparece', async () => {
    await renderBlock({}, FAST)
    await requestAndWait()
    row = { ...EMPTY_ROW, site_enriched_at: '2026-10-08T15:30:00Z', site_enriched_result: 'found', instagram_url: 'https://www.instagram.com/loja/' }
    await until(() => toast.success.mock.calls.length > 0)
    expect(toast.success).toHaveBeenCalledTimes(1)
    expect(toast.success.mock.calls[0][0]).toMatch(/encontramos contato/i)
    expect(button()?.textContent).toContain('Enriquecer pelo site')
    expect(button()?.disabled).toBe(false)
    expect(hrefs()).toContain('https://www.instagram.com/loja/')
  })

  it('leitura que FALHOU: toast de ERRO (nunca "concluída" com sucesso)', async () => {
    await renderBlock({}, FAST)
    await requestAndWait()
    row = { ...EMPTY_ROW, site_enriched_at: '2026-10-08T15:31:00Z', site_enriched_result: 'failed' }
    await until(() => toast.error.mock.calls.length > 0)
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error.mock.calls[0][0]).toMatch(/falhou/i)
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('leitura que não achou nada: toast informativo', async () => {
    await renderBlock({}, FAST)
    await requestAndWait()
    row = { ...EMPTY_ROW, site_enriched_at: '2026-10-08T15:32:00Z', site_enriched_result: 'empty' }
    await until(() => toast.info.mock.calls.length > 0)
    expect(toast.info.mock.calls[0][0]).toMatch(/nada de contato/i)
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('sem resultado dentro do prazo: avisa e destrava o botão, sem afirmar que o lead "não é marcado" (um site fora do ar é marcado como falho)', async () => {
    await renderBlock({}, FAST)
    await requestAndWait()
    await until(() => toast.info.mock.calls.length > 0, 2000)
    expect(toast.info).toHaveBeenCalledTimes(1)
    expect(toast.info.mock.calls[0][0]).toMatch(/ainda sem resultado/i)
    // o aviso antigo dizia "se o site não puder ser lido, o lead não é marcado": falso, o lead é marcado quando o site dá erro
    expect(toast.info.mock.calls[0][0]).not.toMatch(/site não puder ser lido/i)
    expect(button()?.disabled).toBe(false)
    expect(button()?.textContent).toContain('Enriquecer pelo site')
  })

  it('o prazo padrão cobre UM ciclo do servidor (cron de 1 min + execução) e não promete nova tentativa: o servidor para no primeiro erro do site (regra de 09/10/2026)', () => {
    // com 3 tentativas o desfecho de um site fora do ar levou 6 min (09:46 a 09:52) e a tela desistia aos 3; com 1 tentativa cabe em 2 a 4 min
    expect(SITE_ENRICH_WAIT_MAX_MS).toBeGreaterThanOrEqual(2 * 60_000)
    expect(SITE_ENRICH_WAIT_MAX_MS).toBeLessThanOrEqual(4 * 60_000)
  })

  it('enquanto espera, diz que um erro do site encerra a leitura e é avisado aqui (sem prometer tentativas que o servidor não faz)', async () => {
    await renderBlock({}, FAST)
    await requestAndWait()
    const text = container.querySelector('[role="status"]')?.textContent ?? ''
    expect(text).toMatch(/paramos e avisamos/i)
    expect(text).not.toMatch(/até 3 vezes|6 minutos/i)
  })

  it('trocar de lead com o bloco montado larga a espera do lead anterior (sem toast falso nem botão preso)', async () => {
    await renderBlock({ id: 'lead-1' }, { pollMs: 20, waitMaxMs: 5000 })
    await requestAndWait()
    expect(button()?.textContent).toContain('Lendo o site')
    // o pai passa a mostrar OUTRO lead, já lido antes (marca diferente do baseline do lead anterior)
    row = { ...EMPTY_ROW, site_enriched_at: '2026-09-01T10:00:00Z', site_enriched_result: 'found' }
    await act(async () => { root.render(tree({ id: 'lead-2' }, { pollMs: 20, waitMaxMs: 5000 })) })
    await settle()
    await until(() => false, 150) // dá tempo de um eventual toast falso aparecer
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    expect(button()?.textContent).toContain('Enriquecer pelo site')
    expect(button()?.disabled).toBe(false)
  })
})

describe('o que já foi achado', () => {
  it('links de rede social só na forma canônica (javascript:, redirecionador do Facebook e perfil pessoal do LinkedIn não viram link)', async () => {
    row = {
      ...EMPTY_ROW,
      instagram_url: 'https://www.instagram.com/lojaexemplo/',
      facebook_url: 'https://l.facebook.com/l.php?u=https%3A%2F%2Fevil.example',
      linkedin_url: 'https://www.linkedin.com/in/fulano/',
      whatsapp_link: 'https://wa.me/5511988887777',
    }
    await renderBlock()
    expect(hrefs()).toEqual(['https://www.instagram.com/lojaexemplo/', 'https://wa.me/5511988887777'])
    for (const a of Array.from(container.querySelectorAll('a'))) {
      expect(a.getAttribute('rel')).toContain('noopener')
      expect(a.getAttribute('target')).toBe('_blank')
    }
  })

  it('selo de origem sai do lead do PAI (mantido fresco pelo Realtime), só para e-mail vindo do site', async () => {
    await renderBlock({ email: 'contato@loja.com.br', email_source: 'website' })
    expect(container.textContent).toContain('E-mail encontrado no site do lead')
    await renderBlock({ email: 'contato@loja.com.br', email_source: 'manual' })
    expect(container.textContent).not.toContain('E-mail encontrado no site do lead')
    // e-mail apagado/trocado no pai: o selo some mesmo que a consulta do bloco ainda guarde a origem antiga
    await renderBlock({ email: null, email_source: 'website' })
    expect(container.textContent).not.toContain('E-mail encontrado no site do lead')
  })

  it('última leitura com o desfecho e a data em Brasília', async () => {
    row = { ...EMPTY_ROW, site_enriched_at: '2026-10-08T15:30:00Z', site_enriched_result: 'empty' }
    await renderBlock()
    expect(container.textContent).toContain('Nada encontrado no site')
    expect(container.textContent).toMatch(/08\/10\/2026.*12:30/)
  })

  it('leitura que falhou aparece no rótulo (antes ficava sem nenhuma informação)', async () => {
    row = { ...EMPTY_ROW, site_enriched_at: '2026-10-08T15:30:00Z', site_enriched_result: 'failed' }
    await renderBlock()
    expect(container.textContent).toContain('A leitura do site falhou')
  })

  it('sem leitura nem links: nada além do botão', async () => {
    await renderBlock()
    expect(container.querySelectorAll('a')).toHaveLength(0)
    expect(container.textContent).not.toContain('Nada encontrado')
  })
})
