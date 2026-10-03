import type { ApiEndpointDoc } from './apiReference.types'

/** Cursor de exemplo (opaco: o integrador só o copia de volta, nunca o interpreta). */
export const EXAMPLE_NEXT_CURSOR = 'eyJjIjoiMjAyNi0xMC0wMlQxNDowMzoxMS40ODJaIiwiaSI6IjNmMmExZTVhLTk3YzAtNGQ0Zi04MDI5LTFhYjJjM2Q0ZTVmNiJ9'

/**
 * `meta` mostrado nos exemplos de resposta de sucesso. Fonte única da UI (Referência) e do openapi.json,
 * para os dois nunca divergirem do que a API realmente devolve:
 * - toda lista paginada (rota com o parâmetro de query `cursor`) traz `has_more` e `next_cursor`;
 * - rotas com `meta` próprio (`truncated`, `system_status_keys`, `total_leads`, listas sem cursor) o declaram
 *   em `responseMeta`, que tem a palavra final.
 */
export function exampleMeta(endpoint: ApiEndpointDoc, requestId: string): Record<string, unknown> {
  const isPaginated = endpoint.params.some((param) => param.in === 'query' && param.name === 'cursor')
  return {
    request_id: requestId,
    ...(isPaginated ? { has_more: true, next_cursor: EXAMPLE_NEXT_CURSOR } : {}),
    ...endpoint.responseMeta,
  }
}
