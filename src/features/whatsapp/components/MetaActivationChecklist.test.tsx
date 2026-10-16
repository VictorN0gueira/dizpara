import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { DbWhatsAppInstance } from '@/shared/types/database'

// Checklist de ativação da conexão Meta: confere que o motivo específico
// extraído de waba_health (quando a Meta manda um error_code reconhecido)
// substitui o texto genérico do balde billing_status. react-dom/client + act
// (sem @testing-library/react — não é dependência deste projeto).
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@/shared/lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => Promise.resolve({ count: 0 }),
        }),
      }),
    }),
  },
}))

import { MetaActivationChecklist } from './MetaActivationChecklist'

let container: HTMLDivElement
let root: Root

function baseInstance(overrides: Partial<DbWhatsAppInstance>): DbWhatsAppInstance {
  return {
    id: 'inst-1',
    org_id: 'org-1',
    instance_name: 'meta-123',
    phone_number: '+5581999999999',
    status: 'connected',
    evolution_url: null,
    evolution_key: null,
    qr_code: null,
    connected_at: new Date().toISOString(),
    webhook_registered: true,
    created_at: new Date().toISOString(),
    risk_profile: 'equilibrado',
    throttle_reason: null,
    throttle_until: null,
    provider: 'meta_official',
    waba_id: 'waba-1',
    phone_number_id: 'phone-1',
    display_phone_number: '+55 81 99999-9999',
    quality_rating: 'GREEN',
    messaging_limit_tier: 'TIER_250',
    display_name: null,
    is_on_biz_app: null,
    platform_type: null,
    billing_status: 'ok',
    billing_checked_at: new Date().toISOString(),
    waba_currency: null,
    waba_health: null,
    ...overrides,
  }
}

async function renderChecklist(instance: DbWhatsAppInstance) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <MetaActivationChecklist instance={instance} />
      </QueryClientProvider>,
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

describe('MetaActivationChecklist', () => {
  it('billing_status limited sem error_code reconhecido mostra o texto genérico de sempre', async () => {
    await renderChecklist(baseInstance({ billing_status: 'limited', waba_health: { entities: [] } }))
    expect(container.textContent).toContain('Limite de mensagens restrito pela Meta')
  })

  it('billing_status limited com error_code 141010 mostra o motivo real (negócio não verificado)', async () => {
    const waba_health = { entities: [{ entity_type: 'WABA', can_send_message: 'LIMITED', errors: [{ error_code: 141010 }] }] }
    await renderChecklist(baseInstance({ billing_status: 'limited', waba_health }))
    expect(container.textContent).toContain('Negócio não verificado pela Meta')
    expect(container.textContent).not.toContain('Limite de mensagens restrito pela Meta')
  })

  it('billing_status blocked com error_code desconhecido e sem descrição usa o fallback com o código', async () => {
    const waba_health = { entities: [{ entity_type: 'WABA', can_send_message: 'BLOCKED', errors: [{ error_code: 777777 }] }] }
    await renderChecklist(baseInstance({ billing_status: 'blocked', waba_health }))
    expect(container.textContent).toContain('Meta reportou um problema (código 777777)')
  })

  it('billing_status missing continua com o texto curado de pagamento, mesmo com waba_health vazio', async () => {
    await renderChecklist(baseInstance({ billing_status: 'missing', waba_health: null }))
    expect(container.textContent).toContain('Pagamento pendente no WhatsApp Manager')
  })

  it('billing_status ok (ainda sem template aprovado) não mostra nenhum aviso de restrição', async () => {
    await renderChecklist(baseInstance({ billing_status: 'ok' }))
    expect(container.textContent).toContain('Pagamento configurado')
    expect(container.textContent).not.toContain('Meta reportou')
  })
})
