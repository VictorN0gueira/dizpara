import type { DocSection } from './apiDocs.types'
import { AUTH_SECTION, OVERVIEW_SECTION } from './docs/overviewDocs'
import { ERRORS_SECTION, IDEMPOTENCY_SECTION, PAGINATION_SECTION, RESPONSE_SECTION } from './docs/conventionsDocs'
import { LIMITS_SECTION } from './docs/limitsDocs'
import { SECURITY_SECTION, WEBHOOKS_SECTION } from './docs/webhooksDocs'
import { MCP_SECTION } from './docs/mcpDocs'

/**
 * Seções fixas da referência, na ordem em que aparecem no topo da barra lateral.
 * Ficam ANTES dos endpoints (lib/apiReference.ts): é o que o integrador precisa ler
 * uma vez (autenticação, formato, limites) para depois consultar rota por rota.
 */
export const API_DOC_SECTIONS: readonly DocSection[] = [
  OVERVIEW_SECTION,
  AUTH_SECTION,
  RESPONSE_SECTION,
  PAGINATION_SECTION,
  LIMITS_SECTION,
  IDEMPOTENCY_SECTION,
  ERRORS_SECTION,
  WEBHOOKS_SECTION,
  MCP_SECTION,
  SECURITY_SECTION,
]
