import type { ApiEndpointDoc, ApiHttpMethod, ApiResourceDoc } from './apiReference.types'
import type { DocSection } from './apiDocs.types'

// Busca da aba Referência: por caminho, resumo, escopo e método (endpoints) e por
// título/palavras-chave (seções fixas). Sem acento, sem diferença de caixa, e todos
// os termos digitados precisam aparecer (AND) -- "leads criar" acha POST /leads.

export type ReferenceHit =
  | { kind: 'section'; id: string; title: string; subtitle: string }
  | {
      kind: 'endpoint'
      id: string
      resourceId: string
      method: ApiHttpMethod
      path: string
      title: string
      subtitle: string
    }

const MAX_HITS = 50

export function normalizeText(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

function matchesAll(haystack: string, terms: readonly string[]): boolean {
  return terms.every((term) => haystack.includes(term))
}

function endpointHaystack(endpoint: ApiEndpointDoc, resource: ApiResourceDoc): string {
  return normalizeText(
    [endpoint.method, endpoint.path, endpoint.summary, endpoint.scope ?? '', endpoint.id, resource.title].join(' '),
  )
}

function sectionHaystack(section: DocSection): string {
  return normalizeText([section.title, section.summary, ...section.keywords].join(' '))
}

export function searchReference(
  query: string,
  sections: readonly DocSection[],
  resources: readonly ApiResourceDoc[],
): ReferenceHit[] {
  const terms = normalizeText(query).split(/\s+/).filter(Boolean)
  if (terms.length === 0) return []

  const hits: ReferenceHit[] = []
  for (const section of sections) {
    if (matchesAll(sectionHaystack(section), terms)) {
      hits.push({ kind: 'section', id: section.id, title: section.title, subtitle: section.summary })
    }
  }
  for (const resource of resources) {
    for (const endpoint of resource.endpoints) {
      if (!matchesAll(endpointHaystack(endpoint, resource), terms)) continue
      hits.push({
        kind: 'endpoint',
        id: endpoint.id,
        resourceId: resource.id,
        method: endpoint.method,
        path: endpoint.path,
        title: endpoint.summary,
        subtitle: resource.title,
      })
    }
  }
  return hits.slice(0, MAX_HITS)
}
