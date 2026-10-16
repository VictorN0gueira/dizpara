import { describe, expect, test } from 'vitest'
import { capEffectiveCities } from './capEffectiveCities'
import type { Municipio } from './municipiosIndex'
import type { NearbyCity } from './nearbyCities'

function city(codigoIbge: string): Municipio {
  return { codigoIbge, nome: codigoIbge, uf: 'XX', lat: 0, lng: 0 }
}
function nearby(codigoIbge: string, distanceKm: number): NearbyCity {
  return { ...city(codigoIbge), distanceKm }
}

describe('capEffectiveCities', () => {
  test('cidades selecionadas sempre entram, mesmo que sozinhas já preencham o teto', () => {
    const selected = Array.from({ length: 10 }, (_, i) => city(`sel-${i}`))
    const result = capEffectiveCities(selected, [nearby('n1', 5)], 10)
    expect(result).toHaveLength(10)
    expect(result.every(c => c.codigoIbge.startsWith('sel-'))).toBe(true)
  })

  test('preenche o resto com as vizinhas mais próximas primeiro', () => {
    const selected = [city('sel-1')]
    const nearbyCities = [nearby('far', 50), nearby('near', 5), nearby('mid', 20)]
    const result = capEffectiveCities(selected, nearbyCities, 3)
    expect(result.map(c => c.codigoIbge)).toEqual(['sel-1', 'near', 'mid'])
  })

  test('sem corte quando o total já cabe no teto', () => {
    const selected = [city('sel-1')]
    const nearbyCities = [nearby('n1', 5), nearby('n2', 10)]
    const result = capEffectiveCities(selected, nearbyCities, 10)
    expect(result).toHaveLength(3)
  })

  test('sem cidades selecionadas, usa só as vizinhas mais próximas até o teto', () => {
    const nearbyCities = [nearby('far', 50), nearby('near', 5)]
    const result = capEffectiveCities([], nearbyCities, 1)
    expect(result.map(c => c.codigoIbge)).toEqual(['near'])
  })
})
