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
import { loadMediaForEvolution, type LoadedMedia, type MediaLoadReason } from './media-fetch.ts'
import { linkPreviewAllowed } from './link-preview-guard.ts'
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
  /** true = a degradação veio da CONFERÊNCIA DO CONTEÚDO do carrossel antes de enviar (imagem de cartão que não pôde ser
   *  entregue com segurança, ou cartões demais), não de uma falha da Evolution. O chamador NÃO deve contar isso no circuit
   *  breaker de interativas nem gastar a cota diária de interativas do chip: o chip está saudável, o problema é o
   *  conteúdo da campanha, e três envios assim desligariam as interativas de todas as campanhas dele. */
  mediaGuardBlocked?: boolean
}

// Imagem de cartão é pequena, e o que o nosso processo baixa fica em memória (o worker tem 150 MB). Por cartão e no total.
const CAROUSEL_IMAGE_MAX_BYTES = 4 * 1024 * 1024
const CAROUSEL_TOTAL_MAX_CHARS = 16 * 1024 * 1024 // base64 somado dos cartões (~12 MB de arquivo)
// Prazo de TODAS as imagens juntas (o worker morre aos 60 s e ainda falta o envio): cada download usa o que sobrar, até 12 s.
const CAROUSEL_BUDGET_MS = 20_000

// Por que a imagem de um cartão não foi entregue, em português para o `interactive_degraded_reason` que o dono lê.
const MOTIVO_IMAGEM_RECUSADA: Record<MediaLoadReason, string> = {
  blocked: 'a imagem de um cartão não é uma URL pública (ou usa uma porta diferente de 80 e 443, ou traz usuário e senha na URL)',
  media_kind: 'o tipo de mídia da imagem de um cartão é inválido',
  protocol: 'a imagem de um cartão não é uma URL http(s) válida',
  unresolved: 'não foi possível verificar o endereço da imagem de um cartão (DNS sem resposta)',
  redirect: 'o endereço da imagem de um cartão redireciona para um destino que não é público',
  too_many_redirects: 'o endereço da imagem de um cartão redireciona vezes demais',
  too_large: 'a imagem de um cartão é grande demais (limite de 4 MB por imagem)',
  http_error: 'não foi possível baixar a imagem de um cartão (o servidor não devolveu o arquivo)',
  timeout: 'a imagem de um cartão demorou demais para baixar',
  network: 'não foi possível baixar a imagem de um cartão (falha de rede)',
  content_type: 'o endereço da imagem de um cartão devolveu um conteúdo que não é uma imagem (JSON, HTML ou XML)',
}

interface GuardedCarousel {
  /** Mensagem a enviar: no carrossel, com cada `imageUrl` trocada pelo CONTEÚDO (base64) que baixamos. */
  msg: InteractiveMessage
  /** Preenchido quando o conteúdo foi recusado; o chamador degrada para texto sem tentar o carrossel. */
  recusa?: string
}

/**
 * A Evolution baixa a `imageUrl` do carrossel FORA do filtro de egress da VPS, SEGUINDO redirecionamento (provado ao
 * vivo, 2026-11-08): validar só a primeira URL não basta. Aqui o nosso processo baixa cada imagem (validando cada salto,
 * com teto de tamanho e de tempo) e entrega à Evolution o conteúdo em base64 puro, que o carrossel aceita (`data:` não).
 * O guard fica neste módulo (servidor) e NÃO em validateInteractive, que tem um espelho no front com a mesma tabela de casos.
 *
 * As imagens vêm EM SEQUÊNCIA, com o orçamento de bytes e de tempo somado durante a leitura: em paralelo, dez cartões de 4 MB
 * chegaram a ~260 MB de memória medida (o worker tem 150 MB) antes de a soma ser conferida. Não muta `msg`.
 */
async function guardCarouselImages(msg: InteractiveMessage, resolve?: DnsResolver, mediaFetch?: typeof fetch): Promise<GuardedCarousel> {
  if (msg.kind !== 'carousel' || !msg.carousel) return { msg }

  const cards = msg.carousel.cards
  // O jsonb gravado não é revalidado no envio: um carrossel com milhares de cartões geraria milhares de downloads e de
  // consultas de DNS a cada mensagem. Cartões demais já seriam recusados pela Evolution; degrada antes, sem consultar.
  const maxCards = INTERACTIVE_LIMITS.carousel.maxCards
  if (cards.length > maxCards) {
    return { msg, recusa: `carrossel com ${cards.length} cartões (máximo ${maxCards}): as imagens não foram conferidas` }
  }

  // Os cartões costumam repetir a mesma imagem: um download por URL distinta.
  const carregadas = new Map<unknown, LoadedMedia>()
  const limite = Date.now() + CAROUSEL_BUDGET_MS
  let somaBase64 = 0
  for (const card of cards) {
    const url = card.imageUrl ?? ''
    let imagem = carregadas.get(url)
    if (!imagem) {
      const restante = limite - Date.now()
      if (restante <= 0) return { msg, recusa: `imagem do carrossel não entregue (timeout): ${MOTIVO_IMAGEM_RECUSADA.timeout}` }
      imagem = await loadMediaForEvolution(url, { resolve, fetchImpl: mediaFetch, maxBytes: CAROUSEL_IMAGE_MAX_BYTES, kind: 'image', timeoutMs: Math.min(12_000, restante) })
      if (imagem.blocked) {
        const motivo = imagem.reason ?? 'blocked'
        return { msg, recusa: `imagem do carrossel não entregue (${motivo}): ${MOTIVO_IMAGEM_RECUSADA[motivo]}` }
      }
      carregadas.set(url, imagem)
    }

    // A soma é POR CARTÃO, não por URL distinta: o corpo enviado à Evolution repete o base64 a cada cartão (dez cartões com
    // a mesma imagem de 4 MB viram ~53 M de caracteres de corpo). URL do nosso próprio Storage segue direto (`trusted`):
    // não é conteúdo em memória, não entra na soma.
    somaBase64 += imagem.trusted ? 0 : imagem.payload.length
    if (somaBase64 > CAROUSEL_TOTAL_MAX_CHARS) {
      return { msg, recusa: 'imagens do carrossel somam mais que o limite (cerca de 12 MB): as imagens não foram enviadas' }
    }
  }

  // `payload` vazio = cartão sem imagem: segue vazio, nunca a string crua.
  const cardsNormalizados = cards.map((card) => ({ ...card, imageUrl: carregadas.get(card.imageUrl ?? '')?.payload ?? '' }))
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
  resolve?: DnsResolver
}

/**
 * Degrada pro texto equivalente. Delay igual ao de todo outro envio de texto (composingDelayMs em
 * send-whatsapp/index.ts) — sem isso o fallback chegava instantâneo, quebrando a humanização que o resto do sistema
 * garante (Fase 6.2). `viaConteudo` marca a degradação que veio da conferência do conteúdo (ver `mediaGuardBlocked`).
 * A pré-visualização de link só liga se toda URL do texto for pública: a Evolution busca essa URL por conta própria.
 */
async function degradeToText(envio: EnvioInterativo, reason: string | undefined, viaConteudo = false): Promise<DeliverInteractiveResult> {
  const fallbackText = buildFallbackText(envio.bodyText, envio.msg)
  const fallbackResult = await evoFetch(envio.target, `/message/sendText/${encodeURIComponent(envio.instanceName)}`, {
    number: envio.phone,
    text: fallbackText,
    linkPreview: await linkPreviewAllowed(fallbackText, envio.resolve),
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
  /** Injetável pra teste: resolvedor de DNS dos guards (sem isso, a consulta é de verdade). */
  resolve?: DnsResolver,
  /** Injetável pra teste: o fetch que baixa as imagens dos cartões (distinto do que fala com a Evolution). */
  mediaFetch?: typeof fetch,
): Promise<DeliverInteractiveResult> {
  const envio: EnvioInterativo = { target, instanceName, phone, msg, bodyText, delayMs, fetchImpl, resolve }

  // Conteúdo recusado => nem tenta o carrossel: vai direto para o texto equivalente.
  const guarded = await guardCarouselImages(msg, resolve, mediaFetch)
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
