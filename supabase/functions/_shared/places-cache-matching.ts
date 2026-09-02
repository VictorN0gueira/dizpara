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
// embedding. Calibrado com dados reais do text-embedding-3-small em
// 2026-08-02 (verificacao ao vivo, Task 5): sinonimos reais em PT-BR
// ("dentista"/"clinica odontologica" = 0.666, "advogado"/"escritorio de
// advocacia" = 0.668) ficam bem abaixo de 0.90 — um limiar de 0.90 nunca
// aceitaria um match verdadeiro. Nichos relacionados-mas-diferentes
// ("pizzaria"/"restaurante italiano" = 0.592, "dentista"/"medico clinico
// geral" = 0.433) e nichos sem relacao ("academia"/"dentista" = 0.257)
// ficam bem abaixo do cluster de sinonimos — 0.65 separa os dois grupos
// com margem segura em ambos os lados. Reavaliar se admin_places_api_usage()
// mostrar que esta aceitando match errado ou rejeitando sinonimo obvio.
export const EMBEDDING_SIMILARITY_THRESHOLD = 0.65

// Idade maxima (dias) de uma entrada de cache pra ainda ser considerada
// valida, em qualquer uma das 3 camadas de match.
export const CACHE_TTL_DAYS = 30

// Custo de 1 chamada Text Search (Places API New), tier Enterprise +
// Atmosphere (telefone + nota/avaliacoes): US$40/1.000 chamadas =
// US$0,04/chamada. Ver docs/runbooks/google-places-api.md. Usado tanto pra
// registrar gasto real quanto economia evitada em places_api_usage_log.
export const PLACES_TEXT_SEARCH_COST_USD = 0.04

/**
 * Decide se uma pontuacao de similaridade semantica e alta o suficiente
 * pra confiar no match sem risco de entregar nicho errado. Pura, sem I/O.
 */
export function isEmbeddingMatchAcceptable(similarityScore: number): boolean {
  return similarityScore >= EMBEDDING_SIMILARITY_THRESHOLD
}
