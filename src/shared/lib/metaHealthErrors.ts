// src/shared/lib/metaHealthErrors.ts
//
// Extrai o motivo real de um billing_status restrito (limited/blocked) a
// partir de health_status.entities[] -- já persistido em
// whatsapp_instances.waba_health (jsonb) toda vez que a saúde da WABA é
// consultada (check-whatsapp-status/meta-embedded-signup-callback/
// meta-token-refresh), então nenhuma chamada nova à Meta é necessária.
//
// Espelha a mesma filosofia defensiva de deriveBillingStatus() em
// supabase/functions/_shared/whatsapp/waba-health.ts (nunca lança, shape de
// entities[] não é garantido campo-a-campo) -- mas vive aqui porque o
// frontend (Vite) não importa módulos de supabase/functions/_shared/ (Deno).
//
// ACHADO AO VIVO (2026-10-16, instância real meta-1303584199506876): o
// payload de uma WABA real trazia errors[].error_code=138024/138025 --
// "WhatsApp Business calling cannot use SIP" -- que são sobre a capacidade
// can_receive_call_sip (chamada de voz), NÃO sobre can_send_message
// (mensagens). Mostrar a description desses erros como "o motivo do limite
// de mensagens" seria ENGANOSO -- a descrição de um error_code não
// confirmado pode ser sobre uma capacidade totalmente diferente da que está
// restrita. Por isso: só código de error_code CONFIRMADO ao vivo vira texto
// específico (ver KNOWN_META_HEALTH_ERROR_LABELS). O motivo real, nesse
// caso, estava em additional_info[] da própria entidade LIMITED
// ("Your display name has not been approved yet...") -- campo que a Meta
// usa para explicar o status geral da entidade, não uma sub-capacidade.

interface HealthEntity {
  can_send_message?: unknown
  errors?: unknown
  additional_info?: unknown
}

function asEntities(wabaHealth: Record<string, unknown> | null): HealthEntity[] {
  const entities = (wabaHealth as { entities?: unknown } | null)?.entities
  return Array.isArray(entities) ? (entities as HealthEntity[]) : []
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

// additional_info[] vem em INGLÊS, cru, direto da Meta -- nunca exibir sem
// tradução (achado ao vivo 2026-10-16: usuário viu a frase em inglês no
// checklist). Só textos CONFIRMADOS contra a Meta real viram tradução; texto
// desconhecido cai no fallback genérico do chamador (nunca mostra inglês).
const KNOWN_META_ADDITIONAL_INFO_LABELS: { match: string; label: string }[] = [
  {
    match: 'display name has not been approved',
    label: 'Nome de exibição ainda não aprovado pela Meta — o limite de mensagens aumenta depois da aprovação.',
  },
]

function translateKnownAdditionalInfo(text: string): string | null {
  const lower = text.toLowerCase()
  const found = KNOWN_META_ADDITIONAL_INFO_LABELS.find(k => lower.includes(k.match))
  return found?.label ?? null
}

// Devolve o texto pronto pra exibir, ou null se nada confiável foi
// encontrado (o chamador usa o texto genérico do balde billing_status nesse
// caso -- nunca inventa um motivo).
export function extractMetaHealthReason(wabaHealth: Record<string, unknown> | null): string | null {
  const entities = asEntities(wabaHealth)
  if (entities.length === 0) return null

  // 1) Código de error_code CONFIRMADO em qualquer entidade -- maior
  //    confiança, já provado relacionado a can_send_message.
  for (const entity of entities) {
    const errors = Array.isArray(entity.errors) ? entity.errors : []
    for (const err of errors) {
      const code = (err as { error_code?: unknown } | null)?.error_code
      if (typeof code === 'number' && KNOWN_META_HEALTH_ERROR_LABELS[code]) {
        return KNOWN_META_HEALTH_ERROR_LABELS[code]
      }
    }
  }

  // 2) additional_info de uma entidade cujo can_send_message não é
  //    AVAILABLE -- é o campo que a Meta usa pra explicar o status geral da
  //    entidade (ex.: nome de exibição não aprovado), não uma sub-capacidade
  //    isolada como errors[] pode ser. Só traduz se reconhecer o texto --
  //    nunca mostra o inglês cru da Meta.
  for (const entity of entities) {
    if (entity.can_send_message !== 'AVAILABLE' && entity.can_send_message !== undefined) {
      const info = entity.additional_info
      if (Array.isArray(info)) {
        for (const text of info) {
          if (typeof text !== 'string') continue
          const translated = translateKnownAdditionalInfo(text)
          if (translated) return translated
        }
      }
    }
  }

  return null
}
