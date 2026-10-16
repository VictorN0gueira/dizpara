import { describe, expect, test } from 'vitest'
// Importa o Leaflet REAL (sem vi.mock) -- achado real do code-reviewer
// (2026-10-16): radius-map.test.tsx mocka 'leaflet' inteiro, o que escondeu
// um crash real: L.circle(...).getBounds() precisa do círculo estar
// anexado a um mapa (usa this._map internamente); um círculo standalone
// lança "Cannot read properties of undefined (reading 'layerPointToLatLng')".
import { computeFitBounds } from './mapBounds'
import type { Municipio } from './municipiosIndex'

const VITORIA: Municipio = { codigoIbge: '3205309', nome: 'Vitória', uf: 'ES', lat: -20.3222, lng: -40.3381 }
const SAO_PAULO: Municipio = { codigoIbge: '3550308', nome: 'São Paulo', uf: 'SP', lat: -23.5505, lng: -46.6333 }

describe('computeFitBounds (Leaflet real, sem mock)', () => {
  test('sem cidades retorna null', () => {
    expect(computeFitBounds([], 25)).toBeNull()
  })

  test('não lança com 1 cidade (bug real: Circle.getBounds() sem mapa anexado lançava)', () => {
    expect(() => computeFitBounds([VITORIA], 25)).not.toThrow()
  })

  test('não lança com múltiplas cidades e raio 0', () => {
    expect(() => computeFitBounds([VITORIA, SAO_PAULO], 0)).not.toThrow()
  })

  test('os bounds contêm o ponto central de cada cidade', () => {
    const bounds = computeFitBounds([VITORIA, SAO_PAULO], 25)
    expect(bounds).not.toBeNull()
    expect(bounds!.contains([VITORIA.lat, VITORIA.lng])).toBe(true)
    expect(bounds!.contains([SAO_PAULO.lat, SAO_PAULO.lng])).toBe(true)
  })

  test('raio maior produz bounds maiores (mais largos em graus)', () => {
    const small = computeFitBounds([VITORIA], 10)!
    const large = computeFitBounds([VITORIA], 100)!
    const smallWidth = small.getEast() - small.getWest()
    const largeWidth = large.getEast() - large.getWest()
    expect(largeWidth).toBeGreaterThan(smallWidth)
  })
})
