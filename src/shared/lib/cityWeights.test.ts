import { describe, it, expect } from 'vitest'
import { allocateCityTargets, equalWeights, rebalanceWeights } from './cityWeights'

describe('allocateCityTargets', () => {
  it('divide proporcional quando sobra pra todos', () => {
    expect(allocateCityTargets([70, 30], 10)).toEqual([7, 3])
  })
  it('garante minimo 1 por cidade com peso > 0', () => {
    expect(allocateCityTargets([5, 5, 90], 10)).toEqual([2, 1, 7])
  })
  it('maxResults menor que nº de cidades ponderadas -- proporcional puro, sem reserva', () => {
    expect(allocateCityTargets([5, 5, 90], 2)).toEqual([0, 0, 2])
  })
  it('cidade com peso 0 fica de fora', () => {
    expect(allocateCityTargets([0, 100], 10)).toEqual([0, 10])
  })
  it('soma dos alvos sempre bate com maxResults', () => {
    expect(allocateCityTargets([33, 33, 34], 100).reduce((a, b) => a + b, 0)).toBe(100)
  })
})

describe('equalWeights', () => {
  it('2 cidades -- 50/50', () => {
    expect(equalWeights(['a', 'b'])).toEqual({ a: 50, b: 50 })
  })
  it('3 cidades -- soma 100, diferenca maxima de 1 entre elas', () => {
    const w = equalWeights(['a', 'b', 'c'])
    expect(Object.values(w).reduce((x, y) => x + y, 0)).toBe(100)
    expect(Math.max(...Object.values(w)) - Math.min(...Object.values(w))).toBeLessThanOrEqual(1)
  })
  it('lista vazia -- objeto vazio', () => {
    expect(equalWeights([])).toEqual({})
  })
})

describe('rebalanceWeights', () => {
  it('2 cidades -- mexer numa ajusta a outra pro complemento', () => {
    expect(rebalanceWeights({ a: 50, b: 50 }, 'a', 70)).toEqual({ a: 70, b: 30 })
  })
  it('extremo -- arrastar pra 100 zera a outra', () => {
    expect(rebalanceWeights({ a: 50, b: 50 }, 'a', 100)).toEqual({ a: 100, b: 0 })
  })
  it('as outras cidades com peso 0 nao viram negativas quando a mexida sobe', () => {
    const result = rebalanceWeights({ a: 100, b: 0, c: 0 }, 'b', 20)
    expect(result.b).toBe(20)
    expect(result.a).toBeGreaterThanOrEqual(0)
    expect(result.c).toBeGreaterThanOrEqual(0)
    expect(Object.values(result).reduce((x, y) => x + y, 0)).toBe(100)
  })
  it('3+ cidades -- sempre fecha em 100 e a cidade mexida recebe exatamente o valor pedido', () => {
    const result = rebalanceWeights({ a: 33, b: 33, c: 34 }, 'a', 60)
    expect(result.a).toBe(60)
    expect(Object.values(result).reduce((x, y) => x + y, 0)).toBe(100)
    expect(result.b).toBeGreaterThanOrEqual(0)
    expect(result.c).toBeGreaterThanOrEqual(0)
  })
})
