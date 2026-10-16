import { describe, expect, test } from 'vitest'
import { buildLocationFieldValue } from './locationFieldValue'
import type { Municipio } from './municipiosIndex'

const SAO_PAULO: Municipio = { codigoIbge: '3550308', nome: 'São Paulo', uf: 'SP', lat: -23.5505, lng: -46.6333 }
const RIO: Municipio = { codigoIbge: '3304557', nome: 'Rio de Janeiro', uf: 'RJ', lat: -22.9068, lng: -43.1729 }

describe('buildLocationFieldValue', () => {
  test('cidades selecionadas viram "Nome - UF" separadas por vírgula', () => {
    expect(buildLocationFieldValue([SAO_PAULO, RIO], '')).toBe('São Paulo - SP, Rio de Janeiro - RJ')
  })

  test('texto livre sozinho (nenhuma cidade selecionada) passa direto', () => {
    expect(buildLocationFieldValue([], 'Vitoria')).toBe('Vitoria')
  })

  test('cidades selecionadas + texto livre digitado (ainda não escolhido) se combinam', () => {
    expect(buildLocationFieldValue([SAO_PAULO], 'Belo Horiz')).toBe('São Paulo - SP, Belo Horiz')
  })

  test('nem cidade nem texto livre resulta em string vazia', () => {
    expect(buildLocationFieldValue([], '')).toBe('')
  })

  test('texto livre com só espaços é ignorado', () => {
    expect(buildLocationFieldValue([SAO_PAULO], '   ')).toBe('São Paulo - SP')
  })
})
