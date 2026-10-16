import { describe, expect, test } from 'vitest'
import { findCitiesWithinRadius } from './nearbyCities'
import { buildMunicipiosIndex, type Municipio } from './municipiosIndex'

// Coordenadas reais aproximadas, só pra ter distâncias conhecidas:
// Vitória/ES e Vila Velha/ES são vizinhas (~8km). São Paulo fica longe (~900km).
const VITORIA: Municipio = { codigoIbge: '3205309', nome: 'Vitória', uf: 'ES', lat: -20.3222, lng: -40.3381 }
const VILA_VELHA: Municipio = { codigoIbge: '3205200', nome: 'Vila Velha', uf: 'ES', lat: -20.3297, lng: -40.2925 }
const CARIACICA: Municipio = { codigoIbge: '3201308', nome: 'Cariacica', uf: 'ES', lat: -20.2634, lng: -40.4165 }
const SAO_PAULO: Municipio = { codigoIbge: '3550308', nome: 'São Paulo', uf: 'SP', lat: -23.5505, lng: -46.6333 }

const FIXTURE: Municipio[] = [VITORIA, VILA_VELHA, CARIACICA, SAO_PAULO]
const INDEX = buildMunicipiosIndex(FIXTURE)

describe('findCitiesWithinRadius', () => {
  test('acha cidades vizinhas dentro do raio e exclui o(s) centro(s)', () => {
    const result = findCitiesWithinRadius(INDEX, [VITORIA], 15)
    expect(result.map(c => c.nome)).toEqual(['Vila Velha', 'Cariacica'])
    expect(result.some(c => c.nome === 'Vitória')).toBe(false)
  })

  test('não acha cidade fora do raio', () => {
    const result = findCitiesWithinRadius(INDEX, [VITORIA], 15)
    expect(result.some(c => c.nome === 'São Paulo')).toBe(false)
  })

  test('raio maior amplia o resultado', () => {
    const result = findCitiesWithinRadius(INDEX, [VITORIA], 1000)
    expect(result.map(c => c.nome).sort()).toEqual(['Cariacica', 'São Paulo', 'Vila Velha'])
  })

  test('ordena por distância crescente do centro mais próximo', () => {
    const result = findCitiesWithinRadius(INDEX, [VITORIA], 1000)
    for (let i = 1; i < result.length; i++) {
      expect(result[i].distanceKm).toBeGreaterThanOrEqual(result[i - 1].distanceKm)
    }
  })

  test('com múltiplos centros, usa a menor distância até qualquer um deles', () => {
    // Cariacica fica perto de Vitória E Vila Velha -- não deve duplicar
    const result = findCitiesWithinRadius(INDEX, [VITORIA, VILA_VELHA], 15)
    expect(result.filter(c => c.nome === 'Cariacica')).toHaveLength(1)
  })

  test('raio zero ou negativo não retorna nada', () => {
    expect(findCitiesWithinRadius(INDEX, [VITORIA], 0)).toEqual([])
    expect(findCitiesWithinRadius(INDEX, [VITORIA], -10)).toEqual([])
  })

  test('sem cidade-centro não retorna nada', () => {
    expect(findCitiesWithinRadius(INDEX, [], 50)).toEqual([])
  })

  test('não vaza campos internos do índice no resultado', () => {
    const [result] = findCitiesWithinRadius(INDEX, [VITORIA], 15)
    expect(Object.keys(result).sort()).toEqual(['codigoIbge', 'distanceKm', 'lat', 'lng', 'nome', 'uf'])
  })
})
