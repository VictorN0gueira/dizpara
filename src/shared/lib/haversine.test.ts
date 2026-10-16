import { describe, expect, test } from 'vitest'
import { distanceKm } from './haversine'

describe('distanceKm', () => {
  test('distância de um ponto a ele mesmo é zero', () => {
    expect(distanceKm(-23.5505, -46.6333, -23.5505, -46.6333)).toBe(0)
  })

  test('distância aproximada entre São Paulo e Rio de Janeiro (~357km, tolerância 5km)', () => {
    // SP: -23.5505,-46.6333 — RJ: -22.9068,-43.1729
    const d = distanceKm(-23.5505, -46.6333, -22.9068, -43.1729)
    expect(d).toBeGreaterThan(352)
    expect(d).toBeLessThan(362)
  })

  test('é simétrica: distância(A,B) === distância(B,A)', () => {
    const ab = distanceKm(-23.5505, -46.6333, -22.9068, -43.1729)
    const ba = distanceKm(-22.9068, -43.1729, -23.5505, -46.6333)
    expect(ab).toBeCloseTo(ba, 10)
  })
})
