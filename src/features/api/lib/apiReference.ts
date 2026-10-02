import type { ApiEndpointDoc, ApiResourceDoc } from './apiReference.types'
import { RESOURCE_DOCS } from './reference'

/** Toda a referência de endpoints, na ordem de exibição. */
export const API_REFERENCE: ApiResourceDoc[] = RESOURCE_DOCS

/** Busca um endpoint (e o recurso dono dele) pelo id estável. */
export function findEndpoint(
  resources: readonly ApiResourceDoc[],
  endpointId: string,
): { resource: ApiResourceDoc; endpoint: ApiEndpointDoc } | null {
  for (const resource of resources) {
    const endpoint = resource.endpoints.find((e) => e.id === endpointId)
    if (endpoint) return { resource, endpoint }
  }
  return null
}

/**
 * Normaliza `responseExample` para o envelope completo mostrado na UI.
 * Convenção do conteúdo: `responseExample` é o valor de `data`; a UI monta
 * `{ data, error: null, meta }`. Se o autor já colocou o envelope inteiro (objeto
 * com `data` e `error`), ele é respeitado como está -- evita envelope duplicado.
 */
export function buildResponseEnvelope(example: unknown): Record<string, unknown> {
  if (isRecord(example) && 'data' in example && 'error' in example) return example
  return { data: example, error: null, meta: { request_id: 'req_8f3a1c2d4e5b6a7c8d9e0f1a' } }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
