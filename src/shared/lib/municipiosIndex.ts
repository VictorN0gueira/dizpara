import { normalizeForComparison } from '@/shared/lib/string-normalize'

export interface Municipio {
  codigoIbge: string
  nome: string
  uf: string
  lat: number
  lng: number
}

interface IndexedMunicipio extends Municipio {
  // Nome inteiro normalizado (pra prefixo de várias palavras, ex: "vitoria
  // da" -> "Vitória da Conquista") e as palavras separadas (pra prefixo de
  // uma palavra no meio do nome, ex: "conquista" -> "Vitória da Conquista").
  normalizedName: string
  normalizedWords: string[]
}

export interface MunicipiosIndex {
  entries: IndexedMunicipio[]
  byCode: Map<string, Municipio>
}

export function buildMunicipiosIndex(municipios: Municipio[]): MunicipiosIndex {
  const entries = municipios.map(m => {
    const normalizedName = normalizeForComparison(m.nome)
    return {
      ...m,
      normalizedName,
      normalizedWords: normalizedName.split(' ').filter(Boolean),
    }
  })
  const byCode = new Map(municipios.map(m => [m.codigoIbge, m]))
  return { entries, byCode }
}

// Rank menor = match melhor. Achado HIGH do code-reviewer (2026-10-16): sem
// ranking, a busca parava no primeiro N matches na ordem do índice (ordem
// do código IBGE), fazendo 49 municípios reais nunca aparecerem mesmo
// digitando o nome completo exato -- a ordem de descoberta não tinha
// relação nenhuma com "quão bom" é o match.
const RANK_EXACT_NAME = 0
const RANK_NAME_PREFIX = 1
const RANK_WORD_PREFIX = 2
const RANK_NO_MATCH = Infinity

function rankMatch(entry: IndexedMunicipio, normalizedQuery: string): number {
  if (entry.normalizedName === normalizedQuery) return RANK_EXACT_NAME
  if (entry.normalizedName.startsWith(normalizedQuery)) return RANK_NAME_PREFIX
  if (entry.normalizedWords.some(word => word.startsWith(normalizedQuery))) return RANK_WORD_PREFIX
  return RANK_NO_MATCH
}

export function searchMunicipiosByPrefix(
  index: MunicipiosIndex,
  query: string,
  limit: number,
): Municipio[] {
  const normalizedQuery = normalizeForComparison(query)
  if (!normalizedQuery) return []

  // Varre o índice INTEIRO (5571 municípios, scan + sort sub-milissegundo
  // pra esse volume) em vez de parar nos N primeiros matches -- só assim o
  // ranking consegue trazer o melhor match, não só o que aparece primeiro
  // na ordem do código IBGE.
  const matches = index.entries
    .map(entry => ({ entry, rank: rankMatch(entry, normalizedQuery) }))
    .filter(m => m.rank !== RANK_NO_MATCH)
    .sort((a, b) => a.rank - b.rank || a.entry.normalizedName.length - b.entry.normalizedName.length)
    .slice(0, limit)

  // Não vazar os campos internos do índice (normalizedName/normalizedWords).
  return matches.map(({ entry }) => {
    const { codigoIbge, nome, uf, lat, lng } = entry
    return { codigoIbge, nome, uf, lat, lng }
  })
}

export function findMunicipioByCode(index: MunicipiosIndex, codigoIbge: string): Municipio | undefined {
  return index.byCode.get(codigoIbge)
}
