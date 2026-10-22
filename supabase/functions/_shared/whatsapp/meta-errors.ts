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
  // Falha de rede/timeout do NOSSO lado (ver comentário em metaGraphPost,
  // _shared/whatsapp/meta.ts) -- rawBody aqui não é uma resposta JSON real
  // da Graph API, então tentar JSON.parse cairia (silenciosamente) no
  // fallback 'unknown' logo abaixo, e 'unknown' É retentado automaticamente
  // (TRANSIENT_ERRORS em retry-policy.ts). 'send_timeout' fica DE FORA de
  // TRANSIENT_ERRORS de propósito -- não sabemos se a Meta já processou o
  // envio antes da nossa conexão cair, e retentar arrisca duplicar a
  // mensagem pro mesmo lead. Precisa vir ANTES do JSON.parse abaixo.
  if (rawBody.startsWith('NETWORK_ERROR:')) {
    return 'send_timeout'
  }

  // Auto-envio: meta-dispatch.ts detecta ANTES de chamar a Meta (via
  // phoneFingerprint, comparando `to` com o número da própria instância) e
  // nunca chega a fazer o POST -- a Graph API, quando chamada mesmo assim,
  // devolve só "(#100) Invalid parameter" (OAuthException) genérico, sem
  // subcódigo, indistinguível de qualquer outra causa de 'unknown'. Acompanha
  // o mesmo padrão de prefixo sintético do branch NETWORK_ERROR: acima.
  if (rawBody.startsWith('SELF_SEND_BLOCKED:')) {
    return 'self_send_blocked'
  }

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
    case 132007: // Fase 3 (Bloco 1): "Parameter format mismatch" -- parâmetro de template não bate com o componente declarado
    case 132012:
    case 132015: // Fase 3: "Template parameter count mismatch"
    case 132016: return 'template_invalid' // Fase 3: "Template hydrated text is not a well-formed template"
    case 131008: // Fase 3: "Required parameter is missing" em componente de mídia (header/carrossel)
    case 131009: return 'media_unavailable' // Fase 3: "Parameter value is not valid" em componente de mídia (id/link expirado ou inválido)
    case 131049: return 'meta_marketing_limited' // Fase 3: limite de mensagens de marketing da conta atingido
    case 131050: return 'marketing_opted_out' // Fase 3: destinatário optou por não receber mensagens de marketing
    case 131042: return 'billing_not_configured'
    case 131062: return 'bsuid_unsupported' // BSUID (abril/2026): "recipients por BSUID não são suportados para esta mensagem" (ex.: template de autenticação)
    default: return 'unknown'
  }
}
