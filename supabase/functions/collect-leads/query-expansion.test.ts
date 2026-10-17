import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import {
  allocateCityTargets,
  buildEntryWeights,
  computeExcludedCityTexts,
  computeWeightedSlot,
  isValidCityWeights,
  parseCommaList,
  sanitizeCodigoIbgeList,
  suffixSums,
} from './query-expansion.ts'

Deno.test('parseCommaList: separa por vírgula e remove espaços', () => {
  assertEquals(parseCommaList('São Paulo - SP, Campinas - SP', 10), ['São Paulo - SP', 'Campinas - SP'])
})

Deno.test('parseCommaList: entrada undefined vira lista vazia', () => {
  assertEquals(parseCommaList(undefined, 10), [])
})

Deno.test('parseCommaList: entrada vazia vira lista vazia', () => {
  assertEquals(parseCommaList('', 10), [])
})

Deno.test('parseCommaList: remove entradas vazias entre vírgulas consecutivas', () => {
  assertEquals(parseCommaList('São Paulo,, Campinas', 10), ['São Paulo', 'Campinas'])
})

Deno.test('parseCommaList: respeita o teto máximo de entradas', () => {
  const tenCities = Array.from({ length: 15 }, (_, i) => `Cidade ${i}`).join(',')
  assertEquals(parseCommaList(tenCities, 10).length, 10)
})

Deno.test('parseCommaList: lista com uma única cidade (ex: autocomplete sem raio) tem length 1', () => {
  // Confirma o comportamento que a Fase 3 depende: `location` com 1 cidade
  // continua caindo no modo single (multiCity = cities.length > 1), 2+
  // cidades (raio escolhido, Fase 4/5) caem no modo multi — sem precisar de
  // nenhuma mudança no loop principal de collect-leads.
  assertEquals(parseCommaList('Vitória - ES', 10).length, 1)
})

// Achado real de 3 revisores independentes (2026-10-16): codigoIbge do
// payload nunca era validado -- um payload malformado (ex: {length:1}, que
// não é array) fazia o loop de incremento lançar TypeError, caindo no catch
// externo que ESTORNA A RESERVA INTEIRA enquanto os leads já tinham sido
// inseridos -- fraude de cota real e repetível. sanitizeCodigoIbgeList
// garante que só chega ao loop um array de strings no formato real de
// código IBGE de município (7 dígitos, 1º dígito 1-5), sem duplicata, até
// o teto de 10 (mesmo teto de cidades do payload).
Deno.test('sanitizeCodigoIbgeList: aceita array válido de códigos de 7 dígitos', () => {
  assertEquals(sanitizeCodigoIbgeList(['3550308', '3205309'], 10), ['3550308', '3205309'])
})

Deno.test('sanitizeCodigoIbgeList: entrada que não é array vira lista vazia (nunca lança)', () => {
  assertEquals(sanitizeCodigoIbgeList({ length: 1 }, 10), [])
  assertEquals(sanitizeCodigoIbgeList('3550308', 10), [])
  assertEquals(sanitizeCodigoIbgeList(undefined, 10), [])
  assertEquals(sanitizeCodigoIbgeList(null, 10), [])
  assertEquals(sanitizeCodigoIbgeList(42, 10), [])
})

Deno.test('sanitizeCodigoIbgeList: filtra strings que não batem com o formato de 7 dígitos', () => {
  assertEquals(sanitizeCodigoIbgeList(['3550308', 'abc', '123', '99999999'], 10), ['3550308'])
})

Deno.test('sanitizeCodigoIbgeList: filtra código com 1º dígito fora de 1-5 (região inexistente)', () => {
  assertEquals(sanitizeCodigoIbgeList(['3550308', '6550308', '0550308'], 10), ['3550308'])
})

Deno.test('sanitizeCodigoIbgeList: remove duplicatas', () => {
  assertEquals(sanitizeCodigoIbgeList(['3550308', '3550308', '3205309'], 10), ['3550308', '3205309'])
})

Deno.test('sanitizeCodigoIbgeList: respeita o teto máximo (evita array gigante travando o worker)', () => {
  const many = Array.from({ length: 5000 }, (_, i) => String(1000000 + i))
  assertEquals(sanitizeCodigoIbgeList(many, 10).length, 10)
})

Deno.test('sanitizeCodigoIbgeList: array vazio continua vazio', () => {
  assertEquals(sanitizeCodigoIbgeList([], 10), [])
})

Deno.test('allocateCityTargets: divide proporcional quando sobra pra todos', () => {
  assertEquals(allocateCityTargets([70, 30], 10), [7, 3])
})

Deno.test('allocateCityTargets: garante minimo 1 por cidade com peso > 0 (achado do builder-check)', () => {
  // 3 cidades 5%/5%/90%, 10 leads — sem a reserva, o metodo do maior resto
  // puro zeraria uma das duas cidades de 5%. Caso motivador da feature.
  assertEquals(allocateCityTargets([5, 5, 90], 10), [2, 1, 7])
})

Deno.test('allocateCityTargets: maxResults menor que nº de cidades ponderadas -- sem reserva, proporcional puro', () => {
  assertEquals(allocateCityTargets([5, 5, 90], 2), [0, 0, 2])
})

Deno.test('allocateCityTargets: cidade com peso 0 fica de fora', () => {
  assertEquals(allocateCityTargets([0, 100], 10), [0, 10])
})

Deno.test('allocateCityTargets: 1 cidade so -- recebe o total', () => {
  assertEquals(allocateCityTargets([100], 50), [50])
})

Deno.test('allocateCityTargets: lista vazia -- lista vazia', () => {
  assertEquals(allocateCityTargets([], 50), [])
})

Deno.test('allocateCityTargets: soma dos alvos sempre bate com maxResults exato', () => {
  for (const [weights, max] of [[[33, 33, 34], 100], [[60, 40], 7], [[20, 20, 20, 20, 20], 11]] as [number[], number][]) {
    const targets = allocateCityTargets(weights, max)
    assertEquals(targets.reduce((a, b) => a + b, 0), max)
  }
})

Deno.test('isValidCityWeights: nao-array -- invalido', () => {
  assertEquals(isValidCityWeights('nao-e-array', 3), false)
})

Deno.test('isValidCityWeights: mais pesos do que cidades -- invalido', () => {
  assertEquals(isValidCityWeights([50, 50, 50], 2), false)
})

Deno.test('isValidCityWeights: valor negativo -- invalido', () => {
  assertEquals(isValidCityWeights([-10, 110], 2), false)
})

Deno.test('isValidCityWeights: valor nao-finito (NaN/Infinity) -- invalido', () => {
  assertEquals(isValidCityWeights([NaN, 100], 2), false)
  assertEquals(isValidCityWeights([Infinity, 0], 2), false)
})

Deno.test('isValidCityWeights: soma longe de 100 -- invalido', () => {
  assertEquals(isValidCityWeights([10, 10], 2), false)
})

Deno.test('isValidCityWeights: lista vazia -- invalido (nada pra ponderar)', () => {
  assertEquals(isValidCityWeights([], 2), false)
})

Deno.test('isValidCityWeights: pesos validos, soma 100, dentro do nº de cidades -- valido', () => {
  assertEquals(isValidCityWeights([70, 30], 2), true)
  assertEquals(isValidCityWeights([40, 60], 3), true) // menos pesos que cidades (texto livre no resto) -- ok
})

Deno.test('suffixSums: soma do fim para o comeco', () => {
  assertEquals(suffixSums([1, 2, 3]), [6, 5, 3])
})

Deno.test('suffixSums: lista vazia', () => {
  assertEquals(suffixSums([]), [])
})

Deno.test('buildEntryWeights: sem cityTargets -- peso uniforme 1 pra tudo (caminho legado)', () => {
  assertEquals(buildEntryWeights(['SP', 'RJ', undefined], [0, 0, 0], null, 2), [1, 1, 1])
})

Deno.test('buildEntryWeights: com cityTargets -- divide o alvo INTEIRO da cidade entre os nichos (achado da revisao final: fracionar e arredondar pra cima por entrada distorcia multi-nicho)', () => {
  // SP tem alvo 6 com 2 nichos -> 3/3; RJ tem alvo 5 (impar) com 2 nichos -> 3 (nicho 0, pega o resto) / 2 (nicho 1)
  const targets = new Map([['SP', 6], ['RJ', 5]])
  // entries niche-major (cityCount=2): niche0-SP(idx0,nicheIdx0), niche0-RJ(idx1,nicheIdx0), niche1-SP(idx2,nicheIdx1), niche1-RJ(idx3,nicheIdx1)
  assertEquals(buildEntryWeights(['SP', 'RJ', 'SP', 'RJ'], [0, 0, 1, 1], targets, 2), [3, 3, 3, 2])
})

Deno.test('buildEntryWeights: cidade de texto livre fora do map -- peso uniforme de fallback (1)', () => {
  const targets = new Map([['SP', 10]])
  assertEquals(buildEntryWeights(['SP', 'Bairro Qualquer'], [0, 0], targets, 1), [10, 1])
})

Deno.test('allocateCityTargets + buildEntryWeights + suffixSums + computeWeightedSlot: distribuicao exata multi-nicho com oferta ilimitada (achado da revisao final 2026-10-17)', () => {
  const weights = [70, 30]
  const maxResults = 10
  const targets = allocateCityTargets(weights, maxResults) // [7, 3]
  const cityTargets = new Map([['A', targets[0]], ['B', targets[1]]])
  const nicheCount = 3
  // niche-major: niche0-A, niche0-B, niche1-A, niche1-B, niche2-A, niche2-B
  const locTexts = ['A', 'B', 'A', 'B', 'A', 'B']
  const nicheIdxs = [0, 0, 1, 1, 2, 2]
  const entryWeights = buildEntryWeights(locTexts, nicheIdxs, cityTargets, nicheCount)
  const remainingWeightSums = suffixSums(entryWeights)
  // Simula oferta ilimitada: cada entrada consome exatamente seu slot calculado.
  let remaining = maxResults
  const consumedByCity: Record<string, number> = { A: 0, B: 0 }
  for (let i = 0; i < locTexts.length; i++) {
    const slot = computeWeightedSlot(remaining, entryWeights[i], remainingWeightSums[i])
    consumedByCity[locTexts[i]] += slot
    remaining -= slot
  }
  assertEquals(consumedByCity, { A: 7, B: 3 })
  assertEquals(remaining, 0)
})

Deno.test('computeExcludedCityTexts: cidade com peso exatamente 0 fica excluida', () => {
  assertEquals(computeExcludedCityTexts(['A', 'B'], [100, 0]), new Set(['B']))
  assertEquals(computeExcludedCityTexts(['A', 'B'], [0, 100]), new Set(['A']))
})

Deno.test('computeExcludedCityTexts: sem pesos validos -- nenhuma cidade excluida', () => {
  assertEquals(computeExcludedCityTexts(['A', 'B'], null), new Set())
})

Deno.test('computeExcludedCityTexts: cidade com peso positivo mas alvo 0 por escassez NAO e excluida (usa o peso bruto, nao o alvo ja calculado)', () => {
  // 5 cidades com peso 20% cada, mas maxResults so da pra reservar 2 -- o
  // alvo de algumas fica 0 so por escassez, mas nenhuma tem peso 0 de verdade.
  assertEquals(computeExcludedCityTexts(['A', 'B', 'C', 'D', 'E'], [20, 20, 20, 20, 20]), new Set())
})

Deno.test('computeWeightedSlot: remainingWeightSum <= 0 -- devolve remaining inteiro', () => {
  assertEquals(computeWeightedSlot(7, 1, 0), 7)
})

Deno.test('computeWeightedSlot: equivalencia com a formula legada (peso uniforme)', () => {
  // Math.ceil(remaining/entriesLeft) == computeWeightedSlot(remaining, 1, entriesLeft)
  // prova que o caminho sem pesos fica byte-a-byte identico ao atual.
  for (const [remaining, entriesLeft] of [[50, 4], [17, 3], [1, 5], [9, 9]]) {
    assertEquals(computeWeightedSlot(remaining, 1, entriesLeft), Math.ceil(remaining / entriesLeft))
  }
})
