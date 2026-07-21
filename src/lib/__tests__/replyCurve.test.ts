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
})

describe('computeAvgReplyTimeHours', () => {
  it('retorna null quando nenhum recipient tem sent_at e replied_at preenchidos', () => {
    expect(computeAvgReplyTimeHours([{ sent_at: null, replied_at: null }])).toBeNull()
  })

  it('calcula a média em horas, arredondada em 1 casa decimal', () => {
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
})
