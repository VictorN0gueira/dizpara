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
import { allowedMediaUrl, type AllowedMedia, type MediaDropReason } from './media-url-guard.ts'
import type { DnsResolver } from './api/url-guard.ts'
import { buildInteractivePayload } from './interactive-build.ts'
import { buildFallbackText } from './interactive-fallback.ts'
import { INTERACTIVE_LIMITS, type InteractiveMessage } from './interactive-types.ts'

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
  /** true = a degradação veio da CONFERÊNCIA DO CONTEÚDO do carrossel antes de enviar (imagem de cartão recusada pelo
   *  guard de mídia, ou cartões demais), não de uma falha da Evolution. O chamador NÃO deve contar isso no circuit
   *  breaker de interativas nem gastar a cota diária de interativas do chip: o chip está saudável, o problema é o
   *  conteúdo da campanha, e três envios assim desligariam as interativas de todas as campanhas dele. */
  mediaGuardBlocked?: boolean
}

// Por que a imagem de um cartão foi recusada, em português para o `interactive_degraded_reason` que o dono lê.
const MOTIVO_IMAGEM_RECUSADA: Record<MediaDropReason, string> = {
  blocked: 'a imagem de um cartão não é uma URL pública',
  protocol: 'a imagem de um cartão não é uma URL http(s) válida',
  unresolved: 'não foi possível verificar o endereço da imagem de um cartão (DNS sem resposta)',
}

interface GuardedCarousel {
  /** Mensagem a enviar: no carrossel, com cada `imageUrl` já NORMALIZADA (a mesma string que o guard avaliou). */
  msg: InteractiveMessage
  /** Preenchido quando o conteúdo foi recusado; o chamador degrada para texto sem tentar o carrossel. */
  recusa?: string
}

/**
 * A Evolution baixa cada `imageUrl` do carrossel FORA do filtro de egress da VPS e sem validar host nem IP: sem
 * conferir aqui, um owner/admin apontava a imagem de um cartão para um serviço interno. O guard fica neste módulo
 * (servidor) e NÃO em validateInteractive, que tem um espelho no front com a mesma tabela de casos.
 *
 * O que vai à Evolution é SÓ a URL NORMALIZADA que o guard devolveu, nunca a string crua do cartão: com a crua, o
 * valor validado e o enviado podiam divergir (tabulação, barra invertida). Não muta `msg`.
 */
async function guardCarouselImages(msg: InteractiveMessage, resolve?: DnsResolver): Promise<GuardedCarousel> {
  if (msg.kind !== 'carousel' || !msg.carousel) return { msg }

  const cards = msg.carousel.cards
  // O jsonb gravado não é revalidado no envio: um carrossel com milhares de cartões geraria milhares de consultas de
  // DNS em paralelo a cada mensagem. Cartões demais já seriam recusados pela Evolution; degrada antes, sem consultar.
  const maxCards = INTERACTIVE_LIMITS.carousel.maxCards
  if (cards.length > maxCards) {
    return { msg, recusa: `carrossel com ${cards.length} cartões (máximo ${maxCards}): as imagens não foram conferidas` }
  }

  // Os cartões costumam repetir a mesma imagem: uma consulta por URL distinta, todas em paralelo.
  const porUrl = new Map<string, Promise<AllowedMedia>>()
  const conferir = (url: string): Promise<AllowedMedia> => {
    const jaPedida = porUrl.get(url)
    if (jaPedida) return jaPedida
    const nova = allowedMediaUrl(url, resolve)
    porUrl.set(url, nova)
    return nova
  }

  const imagens = await Promise.all(cards.map((card) => conferir(card.imageUrl ?? '')))
  const recusada = imagens.find((imagem) => imagem.blocked)
  if (recusada) {
    const motivo = recusada.reason ?? 'blocked'
    return { msg, recusa: `imageUrl do carrossel bloqueada (${motivo}): ${MOTIVO_IMAGEM_RECUSADA[motivo]}` }
  }

  // `imagens[i].url` vazio = cartão sem imagem: segue vazio, nunca a string crua.
  const cardsNormalizados = cards.map((card, i) => ({ ...card, imageUrl: imagens[i].url }))
  return { msg: { ...msg, carousel: { ...msg.carousel, cards: cardsNormalizados } } }
}

interface EnvioInterativo {
  target: Pick<EvoTarget, 'baseUrl' | 'apiKey'>
  instanceName: string
  phone: string
  msg: InteractiveMessage
  bodyText: string
  delayMs: number
  fetchImpl?: typeof fetch
}

/**
 * Degrada pro texto equivalente. Delay igual ao de todo outro envio de texto (composingDelayMs em
 * send-whatsapp/index.ts) — sem isso o fallback chegava instantâneo, quebrando a humanização que o resto do sistema
 * garante (Fase 6.2). `viaConteudo` marca a degradação que veio da conferência do conteúdo (ver `mediaGuardBlocked`).
 */
async function degradeToText(envio: EnvioInterativo, reason: string | undefined, viaConteudo = false): Promise<DeliverInteractiveResult> {
  const fallbackText = buildFallbackText(envio.bodyText, envio.msg)
  const fallbackResult = await evoFetch(envio.target, `/message/sendText/${encodeURIComponent(envio.instanceName)}`, {
    number: envio.phone,
    text: fallbackText,
    linkPreview: true,
    delay: envio.delayMs,
  }, { fetchImpl: envio.fetchImpl })

  if (fallbackResult.ok) {
    return {
      ok: true,
      degraded: true,
      degradedReason: reason,
      data: fallbackResult.data,
      ...(viaConteudo ? { mediaGuardBlocked: true } : {}),
    }
  }

  // O fallback em texto TAMBÉM falhou — não há mais nada pra degradar; o
  // chamador trata como falha normal de envio (mesmo caminho de erro de hoje).
  return { ok: false, degraded: false, rawError: fallbackResult.rawError, status: fallbackResult.status }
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
  /** Injetável pra teste: resolvedor de DNS do guard de `imageUrl` (sem isso, a consulta é de verdade). */
  resolve?: DnsResolver,
): Promise<DeliverInteractiveResult> {
  const envio: EnvioInterativo = { target, instanceName, phone, msg, bodyText, delayMs, fetchImpl }

  // Conteúdo recusado => nem tenta o carrossel: vai direto para o texto equivalente.
  const guarded = await guardCarouselImages(msg, resolve)
  if (guarded.recusa) return degradeToText(envio, guarded.recusa, true)

  const { path, payload } = buildInteractivePayload(guarded.msg, phone, bodyText, delayMs)
  const result = await evoFetch(target, `${path}/${encodeURIComponent(instanceName)}`, payload, { fetchImpl })

  if (result.ok) return { ok: true, degraded: false, data: result.data }

  const status = result.status
  const isValidationError = status >= 400 && status < 500
  if (!isValidationError) {
    // timeout (status 0) ou 5xx/rede — NÃO degrada, propaga pro chamador decidir retry.
    return { ok: false, degraded: false, rawError: result.rawError, status: result.status }
  }

  // 4xx — prova de não-entrega. Degrada pro texto equivalente.
  return degradeToText(envio, result.rawError)
}
