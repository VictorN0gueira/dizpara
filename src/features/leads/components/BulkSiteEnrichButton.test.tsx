import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// Botão "Enriquecer pelo site" da barra de ações em massa de /leads: só com recurso liberado + permissão, conta só quem tem site,
// pede confirmação acima de 10 (gasta cota) e fala o que o servidor respondeu. react-dom/client + act (sem @testing-library).
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let status: { enabled: boolean; can_enrich: boolean; quota_limit?: number; quota_used?: number } | undefined
const requestSiteEnrichment = vi.fn()
const toast = { success: vi.fn(), info: vi.fn(), error: vi.fn() }

vi.mock('@/shared/hooks/useSiteEnrichStatus', () => ({
  SITE_ENRICH_STATUS_KEY: 'site-enrich-status',
  useSiteEnrichStatus: () => ({ data: status }),
}))
vi.mock('@/shared/lib/siteEnrichmentApi', () => ({ requestSiteEnrichment: (...args: unknown[]) => requestSiteEnrichment(...args) }))
vi.mock('sonner', () => ({ toast: { success: (m: string) => toast.success(m), info: (m: string) => toast.info(m), error: (m: string) => toast.error(m) } }))

import { BulkSiteEnrichButton } from './BulkSiteEnrichButton'

let container: HTMLDivElement
let root: Root
const onDone = vi.fn()

const leadsWithSite = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `l${i}`, website: `https://site${i}.com.br` }))

async function renderButton(leads: Array<{ id: string; website: string | null }>, selectedIds: string[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <BulkSiteEnrichButton leads={leads} selected={new Set(selectedIds)} onDone={onDone} />
      </QueryClientProvider>,
    )
  })
}

const button = () => Array.from(container.querySelectorAll('button')).find((b) => /enriquecer pelo site/i.test(b.textContent ?? ''))
const dialogButton = (label: RegExp) => Array.from(document.body.querySelectorAll('button')).find((b) => label.test(b.textContent ?? '') && !container.contains(b))

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  status = { enabled: true, can_enrich: true, quota_limit: 900, quota_used: 12 }
  requestSiteEnrichment.mockReset()
  onDone.mockReset()
  toast.success.mockReset(); toast.info.mockReset(); toast.error.mockReset()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

describe('BulkSiteEnrichButton', () => {
  it('não renderiza nada com o recurso desligado, sem permissão ou sem estado carregado', async () => {
    const leads = leadsWithSite(3)
    status = { enabled: false, can_enrich: true }
    await renderButton(leads, ['l0'])
    expect(button()).toBeUndefined()
    status = { enabled: true, can_enrich: false }
    await renderButton(leads, ['l0'])
    expect(button()).toBeUndefined()
    status = undefined
    await renderButton(leads, ['l0'])
    expect(button()).toBeUndefined()
  })

  it('mostra quantos selecionados têm site e fica desabilitado quando nenhum tem', async () => {
    const leads = [{ id: 'a', website: 'https://a.com.br' }, { id: 'b', website: null }, { id: 'c', website: '  ' }, { id: 'd', website: 'https://d.com.br' }]
    await renderButton(leads, ['a', 'b', 'c', 'd'])
    expect(button()?.textContent).toContain('(2)')
    expect((button() as HTMLButtonElement).disabled).toBe(false)
    await renderButton(leads, ['b', 'c'])
    expect((button() as HTMLButtonElement).disabled).toBe(true)
  })

  it('até 10 leads: pede direto, só os selecionados com site, e avisa o resultado', async () => {
    requestSiteEnrichment.mockResolvedValueOnce({ ok: true, enqueued: 2, quota_limit: 900, quota_used: 14 })
    const leads = [{ id: 'a', website: 'https://a.com.br' }, { id: 'b', website: null }, { id: 'd', website: 'https://d.com.br' }, { id: 'z', website: 'https://z.com.br' }]
    await renderButton(leads, ['a', 'b', 'd'])
    await act(async () => { button()?.click() })
    expect(requestSiteEnrichment).toHaveBeenCalledWith(['a', 'd'])
    expect(toast.success).toHaveBeenCalledTimes(1)
    expect(toast.success.mock.calls[0][0]).toContain('2 leads entraram na fila')
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('acima de 10 leads: confirma antes (gasta cota) e só pede depois do "sim"', async () => {
    requestSiteEnrichment.mockResolvedValueOnce({ ok: true, enqueued: 12, quota_limit: 900, quota_used: 24 })
    const leads = leadsWithSite(12)
    await renderButton(leads, leads.map((l) => l.id))
    await act(async () => { button()?.click() })
    expect(requestSiteEnrichment).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Enriquecer 12 leads pelo site?')
    await act(async () => { dialogButton(/^enriquecer$/i)?.click() })
    expect(requestSiteEnrichment).toHaveBeenCalledTimes(1)
    expect((requestSiteEnrichment.mock.calls[0][0] as string[])).toHaveLength(12)
  })

  it('cancelar a confirmação não pede nada', async () => {
    const leads = leadsWithSite(11)
    await renderButton(leads, leads.map((l) => l.id))
    await act(async () => { button()?.click() })
    await act(async () => { dialogButton(/cancelar/i)?.click() })
    expect(requestSiteEnrichment).not.toHaveBeenCalled()
  })

  it('recusa do servidor vira erro em português e a tela recarrega mesmo assim (onDone)', async () => {
    requestSiteEnrichment.mockResolvedValueOnce({ ok: false, error: 'forbidden' })
    await renderButton(leadsWithSite(2), ['l0'])
    await act(async () => { button()?.click() })
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error.mock.calls[0][0]).toMatch(/permissão/i)
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('fronteira da confirmação: EXATAMENTE 10 leads pedem direto; 11 pedem confirmação', async () => {
    requestSiteEnrichment.mockResolvedValue({ ok: true, enqueued: 10 })
    const ten = leadsWithSite(10)
    await renderButton(ten, ten.map((l) => l.id))
    await act(async () => { button()?.click() })
    expect(requestSiteEnrichment).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).not.toContain('pelo site?')
    requestSiteEnrichment.mockClear()
    const eleven = leadsWithSite(11)
    await renderButton(eleven, eleven.map((l) => l.id))
    await act(async () => { button()?.click() })
    expect(requestSiteEnrichment).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Enriquecer 11 leads pelo site?')
  })

  it('enquanto o pedido está em andamento: botão desabilitado, "Enviando…" e aria-busy (sem pedido duplicado)', async () => {
    let finish: (v: unknown) => void = () => {}
    requestSiteEnrichment.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    await renderButton(leadsWithSite(2), ['l0'])
    await act(async () => { button()?.click() })
    const busy = Array.from(container.querySelectorAll('button')).find((b) => /enviando/i.test(b.textContent ?? '')) as HTMLButtonElement | undefined
    expect(busy).toBeTruthy()
    expect(busy?.disabled).toBe(true)
    expect(busy?.getAttribute('aria-busy')).toBe('true')
    await act(async () => { busy?.click() })
    expect(requestSiteEnrichment).toHaveBeenCalledTimes(1)
    await act(async () => { finish({ ok: true, enqueued: 1 }); await Promise.resolve() })
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('acessibilidade: o custo e o motivo de estar desabilitado existem em TEXTO (aria-describedby), não só em title', async () => {
    await renderButton(leadsWithSite(3), ['l0'])
    const withSite = button()
    const describedBy = withSite?.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    // o id vem do useId do React ("«r8»"/":r8:"), que não é um seletor CSS válido: getElementById
    expect(document.getElementById(describedBy ?? '')?.textContent).toMatch(/1 da cota/i)
    const noSite = [{ id: 'a', website: null }]
    await renderButton(noSite, ['a'])
    const disabled = button()
    expect(disabled?.disabled).toBe(true)
    expect(document.getElementById(disabled?.getAttribute('aria-describedby') ?? '')?.textContent).toMatch(/nenhum lead selecionado tem site/i)
  })
})
