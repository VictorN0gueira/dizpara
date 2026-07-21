import { describe, it, expect } from 'vitest'
import { buildReplyCurveData, computeAvgReplyTimeHours } from '../replyCurve'

describe('buildReplyCurveData', () => {
  it('retorna vazio quando startedAt é null', () => {
    expect(buildReplyCurveData([{ replied_at: '2026-01-01T12:00:00Z' }], null)).toEqual([])
  })

  it('retorna vazio quando nenhum recipient respondeu', () => {
    const startedAt = '2026-01-01T10:00:00Z'
    expect(buildReplyCurveData([{ replied_at: null }, { replied_at: null }], startedAt)).toEqual([])
  })

  it('agrupa respostas por hora relativa ao início, preenchendo horas vazias com 0', () => {
    const startedAt = '2026-01-01T10:00:00Z'
    const recipients = [
      { replied_at: '2026-01-01T10:15:00Z' }, // hora 0
      { replied_at: '2026-01-01T10:45:00Z' }, // hora 0
      { replied_at: '2026-01-01T12:10:00Z' }, // hora 2
    ]
    expect(buildReplyCurveData(recipients, startedAt)).toEqual([
      { hour: 0, replies: 2 },
      { hour: 1, replies: 0 },
      { hour: 2, replies: 1 },
    ])
  })

  it('ignora replied_at anterior ao início (dado inconsistente)', () => {
    const startedAt = '2026-01-01T10:00:00Z'
    const recipients = [{ replied_at: '2026-01-01T09:00:00Z' }]
    expect(buildReplyCurveData(recipients, startedAt)).toEqual([])
  })

  it('ignora replied_at inválida (não parseável) misturada com válida', () => {
    const startedAt = '2026-01-01T10:00:00Z'
    const recipients = [
      { replied_at: 'data-invalida' }, // ignored
      { replied_at: '2026-01-01T10:30:00Z' }, // hora 0
    ]
    expect(buildReplyCurveData(recipients, startedAt)).toEqual([
      { hour: 0, replies: 1 },
    ])
  })

  it('limita loop a MAX_HOURS (90 dias) para evitar alocação não limitada', () => {
    const startedAt = '2026-01-01T00:00:00Z'
    const recipients = [
      { replied_at: '2026-01-01T01:00:00Z' }, // hora 1
      { replied_at: '2026-04-01T00:00:00Z' }, // exactly 2160 hours (90 days) later
      { replied_at: '2026-06-01T00:00:00Z' }, // way beyond cap, should be capped at 2160
    ]
    const result = buildReplyCurveData(recipients, startedAt)
    // Should cap at MAX_HOURS = 2160, so we have hours 0, 1, ..., 2160 = 2161 points
    expect(result[0]).toEqual({ hour: 0, replies: 0 })
    expect(result[1]).toEqual({ hour: 1, replies: 1 })
    expect(result[result.length - 1]).toEqual({ hour: 2160, replies: 2 }) // 2 recipients at hour 2160 (one at cap, one beyond)
    expect(result.length).toBe(2161) // 0 to 2160 inclusive
  })
})

describe('computeAvgReplyTimeHours', () => {
  it('retorna null quando nenhum recipient tem sent_at e replied_at preenchidos', () => {
    expect(computeAvgReplyTimeHours([{ sent_at: null, replied_at: null }])).toBeNull()
  })

  it('calcula a média em horas, arredondada em 2 casas decimais', () => {
    const recipients = [
      { sent_at: '2026-01-01T10:00:00Z', replied_at: '2026-01-01T11:00:00Z' }, // 1h
      { sent_at: '2026-01-01T10:00:00Z', replied_at: '2026-01-01T13:30:00Z' }, // 3.5h
    ]
    expect(computeAvgReplyTimeHours(recipients)).toBe(2.25)
  })

  it('ignora recipients sem replied_at ou sem sent_at', () => {
    const recipients = [
      { sent_at: '2026-01-01T10:00:00Z', replied_at: '2026-01-01T11:00:00Z' }, // 1h
      { sent_at: null, replied_at: '2026-01-01T11:00:00Z' },
      { sent_at: '2026-01-01T10:00:00Z', replied_at: null },
    ]
    expect(computeAvgReplyTimeHours(recipients)).toBe(1)
  })

  it('ignora recipient com replied_at anterior a sent_at', () => {
    const recipients = [
      { sent_at: '2026-01-01T11:00:00Z', replied_at: '2026-01-01T10:00:00Z' }, // replied before sent — ignored
      { sent_at: '2026-01-01T10:00:00Z', replied_at: '2026-01-01T11:00:00Z' }, // 1h — valid
    ]
    expect(computeAvgReplyTimeHours(recipients)).toBe(1)
  })

  it('ignora sent_at/replied_at inválidas (não parseáveis) misturadas com válida', () => {
    const recipients = [
      { sent_at: 'data-invalida', replied_at: '2026-01-01T11:00:00Z' }, // invalid sent_at — ignored
      { sent_at: '2026-01-01T10:00:00Z', replied_at: 'data-invalida' }, // invalid replied_at — ignored
      { sent_at: '2026-01-01T10:00:00Z', replied_at: '2026-01-01T11:00:00Z' }, // 1h — valid
    ]
    expect(computeAvgReplyTimeHours(recipients)).toBe(1)
  })
})
