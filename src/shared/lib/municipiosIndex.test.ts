import { describe, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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

  test('nome EXATO vem antes de nome que só começa com o mesmo prefixo (Vitória antes de Vitória da Conquista)', () => {
    // Achado real (2026-10-16): sem ranking, a ordem dependia só da posição
    // no índice (ordem do código IBGE) -- "vitoria" podia trazer "Vitória da
    // Conquista" (BA) antes de "Vitória" (ES) dependendo de qual código IBGE
    // é menor, não de qual nome é mais exato.
    const index = buildMunicipiosIndex(FIXTURE)
    const result = searchMunicipiosByPrefix(index, 'vitoria', 10)
    expect(result[0].nome).toBe('Vitória')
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

describe('searchMunicipiosByPrefix contra o JSON real do IBGE (regressão)', () => {
  // Achado HIGH do code-reviewer (2026-10-16): a busca parava no 8º match
  // sem ranking, escaneando na ordem do código IBGE -- 49 municípios reais
  // (inclusive Vitória-ES, a capital usada em todos os exemplos desta
  // feature) não apareciam nem digitando o NOME COMPLETO exato. A fixture
  // de 4 cidades dos testes acima nunca pegaria isso.
  const raw = JSON.parse(
    readFileSync(join(__dirname, '..', 'data', 'ibge-municipios.json'), 'utf-8'),
  ) as { municipios: Municipio[] }
  const REAL_INDEX = buildMunicipiosIndex(raw.municipios)
  const SUGGESTION_LIMIT = 8 // mesmo limite usado por CityAutocomplete em produção

  test('todo município é alcançável digitando o nome completo exato', { timeout: 15000 }, () => {
    // Timeout maior de propósito: este teste roda 5571 buscas COMPLETAS em
    // sequência (bateria de regressão, não cenário real). Medido isoladamente
    // em Node: ~0,34ms por busca individual -- o uso real (1 busca por tecla
    // digitada) não tem nenhum problema de performance.
    const notFound: string[] = []
    for (const m of raw.municipios) {
      const results = searchMunicipiosByPrefix(REAL_INDEX, m.nome, SUGGESTION_LIMIT)
      if (!results.some(r => r.codigoIbge === m.codigoIbge)) notFound.push(`${m.nome} (${m.uf})`)
    }
    expect(notFound).toEqual([])
  })

  test('Vitória-ES aparece ao digitar "vitoria"', () => {
    const results = searchMunicipiosByPrefix(REAL_INDEX, 'vitoria', SUGGESTION_LIMIT)
    expect(results.some(r => r.nome === 'Vitória' && r.uf === 'ES')).toBe(true)
  })

  test('Porto Alegre aparece ao digitar o nome quase completo ("porto alegr")', () => {
    // Limitação conhecida e aceita: "porto" sozinho bate com 37 municípios
    // (Porto Alegre, Porto Seguro, Porto Velho...) e "são"/"sao" com 344 --
    // sem dado de população (fora do escopo desde a Fase 0, de propósito),
    // não há como saber qual é "o mais famoso" sem um critério arbitrário.
    // A garantia real que este fix entrega é: toda cidade é alcançável pelo
    // NOME COMPLETO (teste acima) -- prefixos genéricos de 3-5 letras que
    // colidem com dezenas/centenas de cidades continuam exigindo mais
    // caracteres, como em qualquer autocomplete sem sinal de popularidade.
    const results = searchMunicipiosByPrefix(REAL_INDEX, 'porto alegr', SUGGESTION_LIMIT)
    expect(results.some(r => r.nome === 'Porto Alegre' && r.uf === 'RS')).toBe(true)
  })

  test('São Paulo aparece ao digitar o nome quase completo ("sao paul")', () => {
    const results = searchMunicipiosByPrefix(REAL_INDEX, 'sao paul', SUGGESTION_LIMIT)
    expect(results.some(r => r.nome === 'São Paulo' && r.uf === 'SP')).toBe(true)
  })

  test('cidades homônimas em UFs diferentes aparecem TODAS, não só uma (pedido explícito do usuário)', () => {
    // "Bom Jesus" existe em 5 estados (RS, PI, GO, PB, SC) -- nome exato
    // empata no rank mais alto possível (RANK_EXACT_NAME) pras 5, então
    // nenhuma fica de fora mesmo com o teto de 8 sugestões. Confirmado
    // contra o dataset real: máximo de 5 repetições pra qualquer nome exato,
    // folga segura dentro do limite de 8.
    const results = searchMunicipiosByPrefix(REAL_INDEX, 'Bom Jesus', SUGGESTION_LIMIT)
    const exactMatches = results.filter(r => r.nome === 'Bom Jesus')
    expect(exactMatches.length).toBe(5)
    expect(new Set(exactMatches.map(r => r.uf)).size).toBe(5) // 5 UFs distintas, nenhuma duplicada
  })
})
