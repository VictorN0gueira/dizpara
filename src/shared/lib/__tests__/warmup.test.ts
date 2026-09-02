import { describe, it, expect, vi, afterEach } from 'vitest'
import { getWarmupState, MATURE_DAILY_CAP } from '../warmup'

// Helper: retorna uma string ISO de N dias atrás
function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString()
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('MATURE_DAILY_CAP', () => {
  it('é 1000', () => {
    expect(MATURE_DAILY_CAP).toBe(1000)
  })
})

describe('getWarmupState — sem connectedAt', () => {
  it('retorna dia 1, warmup=true, 15 msgs/dia, lento para null', () => {
    const state = getWarmupState(null)
    expect(state.dayNumber).toBe(1)
    expect(state.isWarmup).toBe(true)
    expect(state.maxPerDay).toBe(15)
    expect(state.maxSpeed).toBe('lento')
  })

  it('retorna dia 1 para undefined', () => {
    const state = getWarmupState(undefined)
    expect(state.dayNumber).toBe(1)
    expect(state.isWarmup).toBe(true)
  })

  it('retorna dia 1 para string inválida', () => {
    const state = getWarmupState('not-a-date')
    expect(state.dayNumber).toBe(1)
    expect(state.isWarmup).toBe(true)
    expect(state.maxPerDay).toBe(15)
  })
})

describe('getWarmupState — dia 1 (conectado recentemente)', () => {
  it('retorna 15 msgs/dia e maxSpeed lento', () => {
    // Conectado 0 dias atrás = dia 1
    const state = getWarmupState(daysAgo(0))
    expect(state.dayNumber).toBe(1)
    expect(state.isWarmup).toBe(true)
    expect(state.maxPerDay).toBe(15)
    expect(state.maxSpeed).toBe('lento')
  })
})

describe('getWarmupState — dia 2', () => {
  it('retorna 25 msgs/dia e maxSpeed lento', () => {
    const state = getWarmupState(daysAgo(1))
    expect(state.dayNumber).toBe(2)
    expect(state.isWarmup).toBe(true)
    expect(state.maxPerDay).toBe(25)
    expect(state.maxSpeed).toBe('lento')
  })
})

describe('getWarmupState — dias 3 e 4', () => {
  it('dia 3 retorna 50 msgs/dia e lento', () => {
    const state = getWarmupState(daysAgo(2))
    expect(state.dayNumber).toBe(3)
    expect(state.maxPerDay).toBe(50)
    expect(state.maxSpeed).toBe('lento')
  })

  it('dia 4 retorna 50 msgs/dia e lento', () => {
    const state = getWarmupState(daysAgo(3))
    expect(state.dayNumber).toBe(4)
    expect(state.maxPerDay).toBe(50)
    expect(state.maxSpeed).toBe('lento')
  })
})

describe('getWarmupState — dias 5 e 6', () => {
  it('dia 5 retorna 80 msgs/dia e medio', () => {
    const state = getWarmupState(daysAgo(4))
    expect(state.dayNumber).toBe(5)
    expect(state.maxPerDay).toBe(80)
    expect(state.maxSpeed).toBe('medio')
  })

  it('dia 6 retorna 80 msgs/dia e medio', () => {
    const state = getWarmupState(daysAgo(5))
    expect(state.dayNumber).toBe(6)
    expect(state.maxPerDay).toBe(80)
    expect(state.maxSpeed).toBe('medio')
  })
})

describe('getWarmupState — dias 7 e 8', () => {
  it('dia 7 retorna 150 msgs/dia e medio', () => {
    const state = getWarmupState(daysAgo(6))
    expect(state.dayNumber).toBe(7)
    expect(state.maxPerDay).toBe(150)
    expect(state.maxSpeed).toBe('medio')
  })

  it('dia 8 retorna 150 msgs/dia e medio', () => {
    const state = getWarmupState(daysAgo(7))
    expect(state.dayNumber).toBe(8)
    expect(state.maxPerDay).toBe(150)
    expect(state.maxSpeed).toBe('medio')
  })
})

describe('getWarmupState — dias 9 e 10', () => {
  it('dia 9 retorna 250 msgs/dia e rapido', () => {
    const state = getWarmupState(daysAgo(8))
    expect(state.dayNumber).toBe(9)
    expect(state.maxPerDay).toBe(250)
    expect(state.maxSpeed).toBe('rapido')
  })

  it('dia 10 retorna 250 msgs/dia e rapido', () => {
    const state = getWarmupState(daysAgo(9))
    expect(state.dayNumber).toBe(10)
    expect(state.maxPerDay).toBe(250)
    expect(state.maxSpeed).toBe('rapido')
  })
})

describe('getWarmupState — dia 11+ (maduro)', () => {
  it('dia 11 retorna isWarmup=false e 1000 msgs/dia', () => {
    const state = getWarmupState(daysAgo(10))
    expect(state.dayNumber).toBe(11)
    expect(state.isWarmup).toBe(false)
    expect(state.maxPerDay).toBe(MATURE_DAILY_CAP)
    expect(state.maxSpeed).toBe('rapido')
  })

  it('dia 30 retorna isWarmup=false e 1000 msgs/dia', () => {
    const state = getWarmupState(daysAgo(29))
    expect(state.dayNumber).toBe(30)
    expect(state.isWarmup).toBe(false)
    expect(state.maxPerDay).toBe(1000)
  })
})
