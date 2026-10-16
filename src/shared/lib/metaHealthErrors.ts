// src/shared/lib/metaHealthErrors.ts
//
// Extrai o(s) error_code real(is) que a Meta devolveu em
// health_status.entities[].errors[] -- já persistido em
// whatsapp_instances.waba_health (jsonb) toda vez que a saúde da WABA é
// consultada (check-whatsapp-status/meta-embedded-signup-callback/
// meta-token-refresh), então nenhuma chamada nova à Meta é necessária.
//
// Espelha a mesma filosofia defensiva de deriveBillingStatus() em
// supabase/functions/_shared/whatsapp/waba-health.ts (nunca lança, shape de
// entities[] não é garantido campo-a-campo) -- mas vive aqui porque o
// frontend (Vite) não importa módulos de supabase/functions/_shared/ (Deno).
// Códigos confirmados ao vivo contra a Meta real (não documentação): se um
// código novo for confirmado, adicionar em KNOWN_META_HEALTH_ERROR_LABELS.

export interface MetaHealthError {
  code: number
  description: string | null
}

// 141006: erro de forma de pagamento (spike 2026-09-23, docs/superpowers/
// specs/2026-09-23-meta-fase3-spikes.md).
// 141010: negócio não verificado -- bloqueou a conta de teste do DizPara de
// verdade (docs/superpowers/specs/2026-09-28-migrar-whatsapp-oficial-
// negocio-design.md), exigiu correção manual fora do app.
const KNOWN_META_HEALTH_ERROR_LABELS: Record<number, string> = {
  141006: 'Forma de pagamento com erro no WhatsApp Manager',
  141010: 'Negócio não verificado pela Meta',
}

export function extractMetaHealthErrors(wabaHealth: Record<string, unknown> | null): MetaHealthError[] {
  const entities = (wabaHealth as { entities?: unknown } | null)?.entities
  if (!Array.isArray(entities)) return []

  const seen = new Set<number>()
  const result: MetaHealthError[] = []
  for (const entity of entities) {
    const errors = (entity as { errors?: unknown } | null)?.errors
    if (!Array.isArray(errors)) continue
    for (const err of errors) {
      const code = (err as { error_code?: unknown } | null)?.error_code
      if (typeof code !== 'number' || seen.has(code)) continue
      seen.add(code)
      const rawDescription = (err as { error_description?: unknown } | null)?.error_description
      result.push({ code, description: typeof rawDescription === 'string' ? rawDescription : null })
    }
  }
  return result
}

export function formatMetaHealthErrorLabel(error: MetaHealthError): string {
  const known = KNOWN_META_HEALTH_ERROR_LABELS[error.code]
  if (known) return known
  return error.description
    ? `Meta reportou: "${error.description}" (código ${error.code})`
    : `Meta reportou um problema (código ${error.code}) — confira os detalhes no WhatsApp Manager`
}
