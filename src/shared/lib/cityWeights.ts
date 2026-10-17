// src/shared/lib/cityWeights.ts
//
// Funções puras de peso por cidade pro slider da feature "Buscar leads por
// raio" (2026-10-16). `allocateCityTargets` é o MESMO contrato/algoritmo de
// supabase/functions/collect-leads/query-expansion.ts (backend, Deno) --
// reimplementado aqui porque o projeto não faz cross-import frontend↔backend
// (convenção já usada em src/shared/lib/metaHealthErrors.ts, que espelha
// supabase/functions/_shared/whatsapp/waba-health.ts pelo mesmo motivo).
// Qualquer mudança no algoritmo do backend precisa ser replicada aqui à mão.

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
    ? weights.map(w => (pool * w) / totalWeight)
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

// Checa se os pesos atuais já estão numa divisão IGUAL pra N cidades --
// independente de QUAL cidade tem o "+1" do resto, só a quantidade importa.
// Compara o MULTISET de valores (ordenado), não um mapeamento chave→valor.
//
// Achado real da revisão final (2026-10-17): a primeira versão comparava
// contra `equalWeights(Object.keys(prev))`, reconstruindo "como era o igual
// antigo" a partir das chaves de `prev` -- mas `Object.keys` em chaves que
// são strings numéricas canônicas (é exatamente o caso de código IBGE, ex.
// "3550308") SEMPRE itera em ordem NUMÉRICA crescente (regra do spec do
// ECMAScript pra "array index-like keys"), nunca na ordem de inserção
// original que `equalWeights` usou quando `prev` foi criado. Resultado: o
// "+1" do resto caía numa cidade DIFERENTE dependendo da ordem de
// enumeração, e a comparação posição-a-posição dava falso positivo sempre
// que o número de cidades tinha resto != 0 ao dividir 100 (3, 6, 7, 8 ou 9
// cidades efetivas) -- disparando o toast de "distribuição redefinida"
// mesmo quando o usuário nunca tinha tocado em nenhum slider. Comparar só o
// CONJUNTO de valores (sem se importar com qual chave tem qual valor)
// elimina o problema de ordenação por completo.
export function isAtEqualDistribution(weights: Record<string, number>): boolean {
  const values = Object.values(weights)
  const n = values.length
  if (n === 0) return true
  const base = Math.floor(100 / n)
  const remainder = 100 - base * n
  const expected = [
    ...new Array(n - remainder).fill(base),
    ...new Array(remainder).fill(base + 1),
  ].sort((a, b) => a - b)
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length === expected.length && sorted.every((v, i) => v === expected[i])
}

// Divide 100 igualmente entre as cidades selecionadas: base = piso(100/n), e
// o resto (100 - base*n) vai 1 a 1 pras primeiras cidades da lista -- mesmo
// espírito do maior resto, só que aqui todo peso de entrada é igual (1), então
// não tem fração pra desempatar por tamanho: a ordem de entrada do usuário
// decide quem recebe o ponto extra.
export function equalWeights(cityIds: string[]): Record<string, number> {
  const n = cityIds.length
  if (n === 0) return {}

  const base = Math.floor(100 / n)
  const remainder = 100 - base * n

  const result: Record<string, number> = {}
  cityIds.forEach((id, i) => {
    result[id] = base + (i < remainder ? 1 : 0)
  })
  return result
}

// Arrasta o slider de `changedId` pra `newValue` (clampado em [0,100]) e
// redistribui o espaço restante (100 - newValue) entre as OUTRAS cidades,
// escalando o peso atual delas proporcionalmente -- quem tinha mais peso
// entre as "outras" perde/ganha mais em valor absoluto, mas a PROPORÇÃO entre
// elas se mantém. Quando a soma das outras é 0 (ex.: só a cidade mexida tinha
// peso), reparte o restante igualmente entre elas (equivalente a tratá-las
// como "peso igual" nesse caso degenerado). O resultado nunca fica negativo
// porque `remaining = 100 - newValue` nunca excede a soma atual das outras
// (current sempre soma 100 por contrato), e o piso + maior resto (mesmo
// padrão de allocateCityTargets, sem a reserva de 1 -- aqui zero é um valor
// válido) garante soma exata, sem reserva mínima: a cidade mexida já tem seu
// valor exato garantido, só as "outras" precisam do ajuste de arredondamento.
export function rebalanceWeights(
  current: Record<string, number>,
  changedId: string,
  newValue: number,
): Record<string, number> {
  const clamped = Math.max(0, Math.min(100, newValue))
  const otherIds = Object.keys(current).filter(id => id !== changedId)

  if (otherIds.length === 0) {
    return { ...current, [changedId]: clamped }
  }

  const remaining = 100 - clamped
  const sumOthers = otherIds.reduce((acc, id) => acc + current[id], 0)

  const raw = sumOthers > 0
    ? otherIds.map(id => (remaining * current[id]) / sumOthers)
    : otherIds.map(() => remaining / otherIds.length)
  const floors = raw.map(Math.floor)
  const remainder = remaining - floors.reduce((a, b) => a + b, 0)

  const order = raw
    .map((_, i) => i)
    .sort((a, b) => (raw[b] - floors[b]) - (raw[a] - floors[a]) || a - b)
  const extra = new Array<number>(otherIds.length).fill(0)
  for (const i of order.slice(0, remainder)) extra[i] = 1

  const othersResolved = new Map(otherIds.map((id, i) => [id, floors[i] + extra[i]]))

  const result: Record<string, number> = {}
  for (const id of Object.keys(current)) {
    result[id] = id === changedId ? clamped : (othersResolved.get(id) ?? 0)
  }
  return result
}
