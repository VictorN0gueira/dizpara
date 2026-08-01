// Orquestra o envio de uma mensagem interativa: monta o payload, envia,
// classifica a resposta, e degrada pra texto equivalente quando (e só
// quando) o erro PROVA não-entrega. Fase 7 do plano de "Mensagens
// Interativas do WhatsApp".
//
// Contrato de degradação (decisão travada no plano):
//   4xx de validação de payload  → degrada pra texto (a Evolution rejeitou o
//                                   payload — prova que a interativa NUNCA
//                                   chegou, então mandar o equivalente em
//                                   texto não duplica nada)
//   timeout/5xx/rede (status 0
//   ou >=500)                    → NÃO degrada — devolve o erro verbatim pro
//                                   chamador, que decide retry exatamente como
//                                   decide hoje pro envio de texto/mídia (não
//                                   sabemos se a interativa chegou ou não; se
//                                   degradasse aqui, um retry automático em
//                                   cima do 5xx duplicaria a mensagem)
//
// Este módulo NÃO decide quota nem gate de maturidade — isso é orquestração
// que já existe no loop de send-whatsapp/index.ts (por chip, por lote) e
// continua lá. Este módulo só sabe "dado que eu decidi tentar, tenta, e me
// diga o que aconteceu".

import { evoFetch, type EvoTarget } from './evolution.ts'
import { buildInteractivePayload } from './interactive-build.ts'
import { buildFallbackText } from './interactive-fallback.ts'
import type { InteractiveMessage } from './interactive-types.ts'

export interface DeliverInteractiveResult {
  ok: boolean
  /** true = a interativa falhou com prova de não-entrega e o texto equivalente foi enviado no lugar. */
  degraded: boolean
  /** Corpo cru do erro que causou a degradação — vira `campaign_recipients.interactive_degraded_reason`. */
  degradedReason?: string
  /** Corpo cru do erro quando `ok:false` — mesmo contrato de `unwrapEvo`, pra `classifyWhatsAppError` continuar funcionando sem mudança. */
  rawError?: string
  /** HTTP status da falha (Fase 8.4) — `classifyWhatsAppError` usa isso pra
   *  classificar 401/403/429/5xx, já que `rawError` nunca traz o status embutido. */
  status?: number
  /** Corpo de resposta bruto do envio bem-sucedido (interativa OU o fallback em
   *  texto) — Fase 2 do plano Anti-ban v3, pra extractWaMessageId() no chamador
   *  correlacionar com o recibo de entrega/leitura. */
  data?: unknown
}

/**
 * `target` já resolvido pelo chamador (mesma estratégia de URL/key que
 * send-whatsapp já usa — este módulo não resolve env nem Vault). `instanceName`
 * é o nome da instância na Evolution — TODOS os endpoints de envio da
 * Evolution API exigem esse segmento na URL (`/message/sendX/{instanceName}`,
 * mesmo padrão de `/message/sendText/${instName}` já usado em
 * send-whatsapp/index.ts para texto/mídia). BUG REAL encontrado em produção
 * (2026-07-27, primeiro teste end-to-end real deste caminho): esse segmento
 * nunca era embutido aqui, apesar do comentário em interactive-build.ts já
 * dizer que era responsabilidade deste módulo — toda mensagem interativa ia
 * pra `/message/sendButtons` sem instância, a Evolution rejeitava a rota, e o
 * erro (não reconhecido por classifyWhatsAppError) caía em `error_kind:
 * 'unknown'`, sem nunca ser logado em lugar nenhum. `phone` é o `number` que
 * a Evolution espera. `bodyText` é o corpo já interpolado e com spintax
 * resolvido (o mesmo que iria pro `description`/pro fallback).
 */
export async function deliverInteractive(
  target: Pick<EvoTarget, 'baseUrl' | 'apiKey'>,
  instanceName: string,
  phone: string,
  msg: InteractiveMessage,
  bodyText: string,
  delayMs: number,
  /** Injetável pra teste — mesma convenção de evoFetch, sem isso não dá pra testar sem rede real. */
  fetchImpl?: typeof fetch,
): Promise<DeliverInteractiveResult> {
  const { path, payload } = buildInteractivePayload(msg, phone, bodyText, delayMs)
  const result = await evoFetch(target, `${path}/${encodeURIComponent(instanceName)}`, payload, { fetchImpl })

  if (result.ok) return { ok: true, degraded: false, data: result.data }

  const status = result.status
  const isValidationError = status >= 400 && status < 500
  if (!isValidationError) {
    // timeout (status 0) ou 5xx/rede — NÃO degrada, propaga pro chamador decidir retry.
    return { ok: false, degraded: false, rawError: result.rawError, status: result.status }
  }

  // 4xx — prova de não-entrega. Degrada pro texto equivalente.
  // delay igual ao de todo outro envio de texto (composingDelayMs em
  // send-whatsapp/index.ts) — sem isso o fallback chegava instantâneo,
  // quebrando a humanização que o resto do sistema garante (Fase 6.2).
  const fallbackText = buildFallbackText(bodyText, msg)
  const fallbackResult = await evoFetch(target, `/message/sendText/${encodeURIComponent(instanceName)}`, {
    number: phone,
    text: fallbackText,
    linkPreview: true,
    delay: delayMs,
  }, { fetchImpl })

  if (fallbackResult.ok) {
    return { ok: true, degraded: true, degradedReason: result.rawError, data: fallbackResult.data }
  }

  // O fallback em texto TAMBÉM falhou — não há mais nada pra degradar; o
  // chamador trata como falha normal de envio (mesmo caminho de erro de hoje).
  return { ok: false, degraded: false, rawError: fallbackResult.rawError, status: fallbackResult.status }
}
