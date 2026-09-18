// Traduz o erro estruturado (JSON) da Graph API da Meta pro mesmo
// WhatsAppErrorKind usado pelo caminho Evolution -- ver tabela completa em
// docs/superpowers/specs/2026-09-18-whatsapp-api-oficial-fase2-provider-envio-design.md,
// seção "meta-errors.ts". Formato de erro real da Meta:
// {"error":{"message":...,"type":...,"code":...,"error_subcode":...,"fbtrace_id":...}}
// -- completamente diferente dos padrões textuais que classifyWhatsAppError
// (_shared/send-errors.ts) casa pro Baileys/Evolution.

import type { WhatsAppErrorKind } from '../send-errors.ts'

interface MetaErrorBody {
  error?: { message?: string; type?: string; code?: number; error_subcode?: number; fbtrace_id?: string }
}

export function classifyMetaError(rawBody: string): WhatsAppErrorKind {
  let code: number | undefined
  try {
    code = (JSON.parse(rawBody) as MetaErrorBody).error?.code
  } catch {
    return 'unknown'
  }
  switch (code) {
    case 131047: return 'outside_24h_window'
    case 131026: return 'invalid_number'
    case 133010: return 'instance_disconnected'
    case 130429:
    case 131048: return 'rate_limited'
    case 190: return 'instance_unauthorized'
    case 132000:
    case 132001:
    case 132005:
    case 132012: return 'template_invalid'
    case 131042: return 'billing_not_configured'
    default: return 'unknown'
  }
}
