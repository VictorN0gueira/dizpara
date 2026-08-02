// Constantes e funcoes puras do pipeline de match em cascata da Places API
// (exato -> trigram -> embedding semantico). Ver
// docs/superpowers/specs/2026-08-02-places-cache-intelligence-design.md.
//
// Ajustar os limiares aqui se os dados reais de admin_places_api_usage()
// mostrarem que estao rejeitando matches bons ou aceitando ruins.

export type MatchType = 'exact' | 'trigram' | 'embedding' | 'miss'

// Similaridade minima de trigram (0-1, funcao similarity() do pg_trgm) pra
// aceitar duas strings de nicho como a mesma busca. Pega erro de digitacao
// e singular/plural (ex: "academia"/"academias").
export const TRIGRAM_QUERY_THRESHOLD = 0.5

// Similaridade minima de trigram pra aceitar duas strings de localizacao
// como a mesma cidade (ex: "Recife"/"Recife, PE"). Mais estrito que o do
// nicho porque cidades erradas nunca devem casar.
export const TRIGRAM_LOCATION_THRESHOLD = 0.6

// Similaridade de cosseno minima (0-1) pra aceitar um match semantico via
// embedding. ALTO de proposito: o risco de um limiar permissivo aqui e
// entregar leads de um nicho ERRADO pra uma org, silenciosamente. Melhor
// perder uma economia ocasional do que arriscar isso.
export const EMBEDDING_SIMILARITY_THRESHOLD = 0.90

// Idade maxima (dias) de uma entrada de cache pra ainda ser considerada
// valida, em qualquer uma das 3 camadas de match.
export const CACHE_TTL_DAYS = 30

// Custo de 1 chamada Text Search (Places API New), tier Enterprise +
// Atmosphere (telefone + nota/avaliacoes): US$40/1.000 chamadas =
// US$0,04/chamada. Ver instrucoes/google-places-api.md. Usado tanto pra
// registrar gasto real quanto economia evitada em places_api_usage_log.
export const PLACES_TEXT_SEARCH_COST_USD = 0.04

/**
 * Decide se uma pontuacao de similaridade semantica e alta o suficiente
 * pra confiar no match sem risco de entregar nicho errado. Pura, sem I/O.
 */
export function isEmbeddingMatchAcceptable(similarityScore: number): boolean {
  return similarityScore >= EMBEDDING_SIMILARITY_THRESHOLD
}
