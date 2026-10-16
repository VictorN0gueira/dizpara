import { describe, expect, test } from 'vitest'
import { buildMunicipiosIndex, searchMunicipiosByPrefix, findMunicipioByCode, type Municipio } from './municipiosIndex'

const FIXTURE: Municipio[] = [
  { codigoIbge: '2933307', nome: 'Vitória da Conquista', uf: 'BA', lat: -14.8619, lng: -40.8444 },
  { codigoIbge: '3205309', nome: 'Vitória', uf: 'ES', lat: -20.3222, lng: -40.3381 },
  { codigoIbge: '4314902', nome: 'Porto Alegre', uf: 'RS', lat: -30.0346, lng: -51.2177 },
  { codigoIbge: '3550308', nome: 'São Paulo', uf: 'SP', lat: -23.5505, lng: -46.6333 },
]

describe('buildMunicipiosIndex + searchMunicipiosByPrefix', () => {
  test('encontra por prefixo exato do nome', () => {
    const index = buildMunicipiosIndex(FIXTURE)
    const result = searchMunicipiosByPrefix(index, 'Vitória da', 10)
    expect(result.map(m => m.nome)).toEqual(['Vitória da Conquista'])
  })

  test('ignora acento e caixa ao buscar por prefixo', () => {
    const index = buildMunicipiosIndex(FIXTURE)
    const result = searchMunicipiosByPrefix(index, 'vitoria', 10)
    expect(result.map(m => m.nome).sort()).toEqual(['Vitória', 'Vitória da Conquista'])
  })

  test('casa também pela segunda palavra do nome (ex: "conquista" acha "Vitória da Conquista")', () => {
    const index = buildMunicipiosIndex(FIXTURE)
    const result = searchMunicipiosByPrefix(index, 'conquista', 10)
    expect(result.map(m => m.nome)).toEqual(['Vitória da Conquista'])
  })

  test('respeita o limite de resultados', () => {
    const index = buildMunicipiosIndex(FIXTURE)
    const result = searchMunicipiosByPrefix(index, 'vitoria', 1)
    expect(result).toHaveLength(1)
  })

  test('query vazia não retorna nada (evita despejar os 4 municípios)', () => {
    const index = buildMunicipiosIndex(FIXTURE)
    expect(searchMunicipiosByPrefix(index, '', 10)).toEqual([])
    expect(searchMunicipiosByPrefix(index, '   ', 10)).toEqual([])
  })

  test('query sem nenhuma cidade correspondente retorna lista vazia', () => {
    const index = buildMunicipiosIndex(FIXTURE)
    expect(searchMunicipiosByPrefix(index, 'xyzxyz', 10)).toEqual([])
  })

  test('não vaza campos internos do índice (normalizedName/normalizedWords) no resultado', () => {
    const index = buildMunicipiosIndex(FIXTURE)
    const [result] = searchMunicipiosByPrefix(index, 'São Paulo', 1)
    expect(result).toEqual({ codigoIbge: '3550308', nome: 'São Paulo', uf: 'SP', lat: -23.5505, lng: -46.6333 })
    expect(Object.keys(result)).toEqual(['codigoIbge', 'nome', 'uf', 'lat', 'lng'])
  })
})

describe('findMunicipioByCode', () => {
  test('encontra pelo código IBGE', () => {
    const index = buildMunicipiosIndex(FIXTURE)
    expect(findMunicipioByCode(index, '3550308')?.nome).toBe('São Paulo')
  })

  test('retorna undefined pra código inexistente', () => {
    const index = buildMunicipiosIndex(FIXTURE)
    expect(findMunicipioByCode(index, '0000000')).toBeUndefined()
  })
})
