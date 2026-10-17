// Autocomplete de cidades + raio visual (2026-10-16): extraído da lógica
// inline de index.ts que já existia pra `niches`/`cities`. Documenta e
// protege um comportamento que a feature de raio passou a depender: quando
// `location` traz 2+ cidades separadas por vírgula (a lista de "cidade
// escolhida + vizinhas dentro do raio", calculada no frontend via Haversine
// — ver src/shared/lib/haversine.ts), isso já cai no modo multi-cidade
// (cities.length > 1) do loop principal, que NÃO roda buildExpansionPool
// (expansão por string "e região"/zonas) — distribui cota por cidade real
// em vez disso. Ou seja: a feature de raio não precisou de NENHUMA mudança
// no mecanismo de busca em si, só do frontend mandar a lista certa.
export function parseCommaList(value: string | undefined, max: number): string[] {
  return (value ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, max)
}

const CODIGO_IBGE_RE = /^[1-5][0-9]{6}$/

// Achado real de 3 revisores independentes (2026-10-16): codigoIbge do
// payload (preenchido pelo frontend quando o usuário escolhe uma cidade na
// autocomplete) nunca era validado. Um payload malformado -- não-array,
// item fora do formato, ou um array gigante -- fazia o loop de incremento
// em index.ts lançar exceção ou travar o worker; a exceção caía no catch
// externo, que estorna a RESERVA INTEIRA mesmo com os leads já inseridos na
// base (fraude de cota real e repetível). Filtra em vez de lançar: nenhum
// valor inválido aqui deve impedir a busca de prosseguir, já que o contador
// de popularidade é best-effort por natureza.
export function sanitizeCodigoIbgeList(input: unknown, max: number): string[] {
  if (!Array.isArray(input)) return []
  const valid = input.filter((c): c is string => typeof c === 'string' && CODIGO_IBGE_RE.test(c))
  return [...new Set(valid)].slice(0, max)
}

// Pesos vêm do frontend em porcentagem (slider por cidade). Entrada inválida
// não derruba a busca: cai no comportamento atual (divisão igual), então o
// caller só precisa checar o retorno de `isValidCityWeights`.
export function isValidCityWeights(input: unknown, cityCount: number): input is number[] {
  if (!Array.isArray(input)) return false
  if (input.length === 0 || input.length > cityCount) return false
  if (!input.every((w): w is number => typeof w === 'number' && Number.isFinite(w) && w >= 0)) return false
  const sum = input.reduce((a, b) => a + b, 0)
  return Math.abs(sum - 100) < 1
}

export function suffixSums(values: number[]): number[] {
  const out = new Array(values.length)
  let acc = 0
  for (let i = values.length - 1; i >= 0; i--) { acc += values[i]; out[i] = acc }
  return out
}

// Quando não há remainingWeightSum (todas as entradas restantes sem peso),
// devolve o restante inteiro: é o mesmo resultado do caminho legado, que
// não reparte nada entre entradas que já não têm peso.
export function computeWeightedSlot(remaining: number, entryWeight: number, remainingWeightSum: number): number {
  if (remainingWeightSum <= 0) return remaining
  return Math.ceil(remaining * entryWeight / remainingWeightSum)
}

// Peso uniforme 1 é o fallback de propósito: texto livre (bairro, região) fora
// do map cai no mesmo peso do caminho sem pesos, então ambos se comportam igual.
export function buildEntryWeights(
  locTexts: (string | undefined)[],
  cityTargets: Map<string, number> | null,
  nicheCount: number,
): number[] {
  return locTexts.map(locText => {
    if (cityTargets === null || locText === undefined) return 1
    const target = cityTargets.get(locText)
    return target === undefined ? 1 : target / nicheCount
  })
}

// Método do maior resto com reserva de 1 lead por cidade com peso > 0: a
// reserva evita que uma cidade de peso baixo (mas > 0) fique com 0 leads, o
// que contradiz a promessa da feature. Sem leads suficientes para reservar
// (maxResults < cidades ponderadas), cai no maior resto puro, porque a
// garantia é impossível nesse caso.
export function allocateCityTargets(weights: number[], maxResults: number): number[] {
  const n = weights.length
  if (n === 0) return []
  if (n === 1) return [maxResults]

  const nonZeroCount = weights.filter(w => w > 0).length
  if (nonZeroCount === 0) return weights.map(() => 0)

  const canReserve = maxResults >= nonZeroCount
  const reserved: number[] = weights.map(w => (canReserve && w > 0 ? 1 : 0))
  const pool = maxResults - reserved.reduce((a, b) => a + b, 0)

  const totalWeight = weights.reduce((a, b) => a + b, 0)
  const raw = totalWeight > 0
    ? weights.map(w => pool * w / totalWeight)
    : weights.map(w => (w > 0 ? pool / nonZeroCount : 0))
  const floors = raw.map(Math.floor)
  const remainder = pool - floors.reduce((a, b) => a + b, 0)

  // Desempate pelo índice original: a ordem de entrada é a prioridade do usuário.
  const order = raw
    .map((_, i) => i)
    .sort((a, b) => (raw[b] - floors[b]) - (raw[a] - floors[a]) || a - b)
  const extra = new Array<number>(n).fill(0)
  for (const i of order.slice(0, remainder)) extra[i] = 1

  return weights.map((_, i) => reserved[i] + floors[i] + extra[i])
}
