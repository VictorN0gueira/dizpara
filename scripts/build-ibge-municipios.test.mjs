import { describe, expect, test } from 'vitest'
import {
  parseIbgeMunicipiosResponse,
  parseKelvinsCsv,
  mergeMunicipios,
  shouldSkipFetch,
} from './build-ibge-municipios.mjs'

describe('parseIbgeMunicipiosResponse', () => {
  test('extrai codigoIbge, nome e uf do shape real da API do IBGE', () => {
    const raw = [
      {
        id: 3550308,
        nome: 'São Paulo',
        microrregiao: { mesorregiao: { UF: { sigla: 'SP' } } },
      },
    ]
    expect(parseIbgeMunicipiosResponse(raw)).toEqual([
      { codigoIbge: '3550308', nome: 'São Paulo', uf: 'SP' },
    ])
  })

  test('usa regiao-imediata.regiao-intermediaria.UF quando microrregiao é null (caso real: Boa Esperança do Norte/MT, id 5101837)', () => {
    const raw = [
      {
        id: 5101837,
        nome: 'Boa Esperança do Norte',
        microrregiao: null,
        'regiao-imediata': { 'regiao-intermediaria': { UF: { sigla: 'MT' } } },
      },
    ]
    expect(parseIbgeMunicipiosResponse(raw)).toEqual([
      { codigoIbge: '5101837', nome: 'Boa Esperança do Norte', uf: 'MT' },
    ])
  })

  test('lança erro claro se um registro não tiver UF em nenhum dos dois caminhos (shape mudou)', () => {
    const raw = [{ id: 1, nome: 'Teste', microrregiao: null, 'regiao-imediata': null }]
    expect(() => parseIbgeMunicipiosResponse(raw)).toThrow(/UF/)
  })
})

describe('parseKelvinsCsv', () => {
  test('extrai codigoIbge, lat e lng do CSV (ignora outras colunas)', () => {
    const csv =
      'codigo_ibge,nome,latitude,longitude,capital,codigo_uf,siafi_id,ddd,fuso_horario\n' +
      '3550308,São Paulo,-23.5505,-46.6333,1,35,7107,11,America/Sao_Paulo\n' +
      '5200050,Abadia de Goiás,-16.7573,-49.4412,0,52,1050,62,America/Sao_Paulo\n'
    expect(parseKelvinsCsv(csv)).toEqual([
      { codigoIbge: '3550308', lat: -23.5505, lng: -46.6333 },
      { codigoIbge: '5200050', lat: -16.7573, lng: -49.4412 },
    ])
  })

  test('ignora linhas em branco', () => {
    const csv = 'codigo_ibge,nome,latitude,longitude\n3550308,São Paulo,-23.5505,-46.6333\n\n'
    expect(parseKelvinsCsv(csv)).toHaveLength(1)
  })
})

describe('mergeMunicipios', () => {
  test('junta nome/uf do IBGE com lat/lng do CSV pelo codigoIbge', () => {
    const ibgeList = [{ codigoIbge: '3550308', nome: 'São Paulo', uf: 'SP' }]
    const coordsList = [{ codigoIbge: '3550308', lat: -23.5505, lng: -46.6333 }]
    const { municipios, warnings } = mergeMunicipios(ibgeList, coordsList)
    expect(municipios).toEqual([
      { codigoIbge: '3550308', nome: 'São Paulo', uf: 'SP', lat: -23.5505, lng: -46.6333 },
    ])
    expect(warnings).toEqual([])
  })

  test('pula município do IBGE sem coordenada correspondente e avisa', () => {
    const ibgeList = [
      { codigoIbge: '3550308', nome: 'São Paulo', uf: 'SP' },
      { codigoIbge: '9999999', nome: 'Cidade Fantasma', uf: 'XX' },
    ]
    const coordsList = [{ codigoIbge: '3550308', lat: -23.5505, lng: -46.6333 }]
    const { municipios, warnings } = mergeMunicipios(ibgeList, coordsList)
    expect(municipios).toHaveLength(1)
    expect(warnings).toEqual(['9999999 (Cidade Fantasma/XX) sem coordenada no CSV — pulado'])
  })
})

describe('shouldSkipFetch', () => {
  test('pula o fetch se o arquivo existente tem menos de 30 dias', () => {
    const now = new Date('2026-10-16T00:00:00Z')
    const generatedAt = '2026-10-01T00:00:00Z' // 15 dias atrás
    expect(shouldSkipFetch(generatedAt, now, 30)).toBe(true)
  })

  test('refaz o fetch se o arquivo existente tem mais de 30 dias', () => {
    const now = new Date('2026-10-16T00:00:00Z')
    const generatedAt = '2026-08-01T00:00:00Z' // > 30 dias atrás
    expect(shouldSkipFetch(generatedAt, now, 30)).toBe(false)
  })

  test('refaz o fetch se não existe arquivo prévio', () => {
    expect(shouldSkipFetch(null, new Date(), 30)).toBe(false)
  })
})
