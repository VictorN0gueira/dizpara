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

export function searchMunicipiosByPrefix(
  index: MunicipiosIndex,
  query: string,
  limit: number,
): Municipio[] {
  const normalizedQuery = normalizeForComparison(query)
  if (!normalizedQuery) return []

  const results: Municipio[] = []
  for (const entry of index.entries) {
    const matches =
      entry.normalizedName.startsWith(normalizedQuery) ||
      entry.normalizedWords.some(word => word.startsWith(normalizedQuery))
    if (matches) {
      // Não vazar os campos internos do índice (normalizedName/normalizedWords).
      const { codigoIbge, nome, uf, lat, lng } = entry
      results.push({ codigoIbge, nome, uf, lat, lng })
      if (results.length >= limit) break
    }
  }
  return results
}

export function findMunicipioByCode(index: MunicipiosIndex, codigoIbge: string): Municipio | undefined {
  return index.byCode.get(codigoIbge)
}
