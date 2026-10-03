import type { ApiEndpointDoc, ApiResourceDoc } from './apiReference.types'
import { exampleMeta } from './exampleMeta'
import { RESOURCE_DOCS } from './reference'

const EXAMPLE_REQUEST_ID = 'req_8f3a1c2d4e5b6a7c8d9e0f1a'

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
export function buildResponseEnvelope(example: unknown, endpoint?: ApiEndpointDoc): Record<string, unknown> {
  if (isRecord(example) && 'data' in example && 'error' in example) return example
  const meta = endpoint ? exampleMeta(endpoint, EXAMPLE_REQUEST_ID) : { request_id: EXAMPLE_REQUEST_ID }
  return { data: example, error: null, meta }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
