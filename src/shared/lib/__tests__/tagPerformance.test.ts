import { describe, it, expect } from 'vitest'
import { buildTagPerformance } from '../tagPerformance'

describe('buildTagPerformance', () => {
  it('retorna vazio quando nenhum recipient tem tags', () => {
    const recipients = [
      { status: 'enviado' as const, replied_at: null, leads: { tags: null } },
      { status: 'enviado' as const, replied_at: null, leads: null },
    ]
    expect(buildTagPerformance(recipients, 'whatsapp')).toEqual([])
  })

  it('agrupa por tag e calcula taxa de entrega e engajamento (whatsapp usa replied_at)', () => {
    const recipients = [
      { status: 'enviado' as const, replied_at: '2026-01-01T00:00:00Z', leads: { tags: ['vip'] } },
      { status: 'enviado' as const, replied_at: null, leads: { tags: ['vip'] } },
      { status: 'falhou' as const, replied_at: null, leads: { tags: ['vip'] } },
    ]
    const result = buildTagPerformance(recipients, 'whatsapp')
    expect(result).toEqual([
      { tag: 'vip', total: 3, deliveryRate: 2 / 3, engagementRate: 1 / 2 },
    ])
  })

  it('email usa status abriu/clicou para engajamento, não replied_at', () => {
    const recipients = [
      { status: 'abriu' as const, replied_at: null, leads: { tags: ['newsletter'] } },
      { status: 'enviado' as const, replied_at: null, leads: { tags: ['newsletter'] } },
    ]
    const result = buildTagPerformance(recipients, 'email')
    expect(result).toEqual([
      { tag: 'newsletter', total: 2, deliveryRate: 1, engagementRate: 0.5 },
    ])
  })

  it('um recipient com múltiplas tags conta para cada tag separadamente', () => {
    const recipients = [
      { status: 'enviado' as const, replied_at: null, leads: { tags: ['a', 'b'] } },
    ]
    const result = buildTagPerformance(recipients, 'whatsapp')
    expect(result).toEqual([
      { tag: 'a', total: 1, deliveryRate: 1, engagementRate: 0 },
      { tag: 'b', total: 1, deliveryRate: 1, engagementRate: 0 },
    ])
  })

  it('engagementRate é null quando não há nenhum destinatário entregue para a tag (evita divisão por zero)', () => {
    const recipients = [
      { status: 'falhou' as const, replied_at: null, leads: { tags: ['sozinho'] } },
    ]
    const result = buildTagPerformance(recipients, 'whatsapp')
    expect(result).toEqual([
      { tag: 'sozinho', total: 1, deliveryRate: 0, engagementRate: null },
    ])
  })

  it('resultado é ordenado por total de destinatários, decrescente', () => {
    const recipients = [
      { status: 'enviado' as const, replied_at: null, leads: { tags: ['pequena'] } },
      { status: 'enviado' as const, replied_at: null, leads: { tags: ['grande'] } },
      { status: 'enviado' as const, replied_at: null, leads: { tags: ['grande'] } },
    ]
    const result = buildTagPerformance(recipients, 'whatsapp')
    expect(result.map(r => r.tag)).toEqual(['grande', 'pequena'])
  })
})
