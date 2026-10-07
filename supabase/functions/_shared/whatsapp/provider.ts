// supabase/functions/_shared/whatsapp/provider.ts
//
// Camada de despacho pro envio via API oficial do WhatsApp (Meta Cloud API).
// Chamado pelos motores de automação (trigger-processor, flow-processor)
// quando whatsapp_instances.provider === 'meta_official' -- o caminho
// Evolution existente continua 100% inalterado nos dois motores.
//
// Fora de escopo (YAGNI): esta interface só cobre o que trigger-processor e
// flow-processor precisam hoje (texto + mídia simples). send-whatsapp (motor
// de Campanhas) é uma Fase 2b separada, com maior risco -- ver
// docs/superpowers/specs/2026-09-18-whatsapp-api-oficial-fase2-provider-envio-design.md.

import { metaGraphPost } from './meta.ts'
import { validateTemplateParameters, type MetaTemplateAnyParameter } from './template-params.ts'

// components[].parameters vem pronto (já mapeado por buildNamedParameters/
// buildPositionalParameters em template-params.ts, ou por
// buildTemplateSendComponents em template-send.ts pro caminho de template
// rico) -- sendViaMetaOfficial só valida e encaminha, não faz mapeamento de
// variável nenhum.
export interface MetaTemplateCardComponent {
  card_index: number
  components: MetaTemplateComponent[]
}

export interface MetaTemplateComponent {
  type: 'body' | 'header' | 'button' | 'carousel'
  sub_type?: 'url' | 'quick_reply' | 'copy_code'
  index?: string
  parameters?: MetaTemplateAnyParameter[]
  cards?: MetaTemplateCardComponent[]
}

export interface MetaTemplateParams {
  name: string
  language: string
  components: MetaTemplateComponent[]
}

export interface MetaSendParams {
  instanceId: string
  phoneNumberId: string
  // telefone E.164, sem formatação (ex.: "5581999999999"). Opcional desde a Task 21
  // do plano BSUID (docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md):
  // lead sem telefone é enviado por `recipientBsuid`. Os dois juntos: o telefone
  // vence (nunca mandar os dois -- a Meta também prioriza `to`).
  to?: string
  // BSUID do destinatário (`recipient` na Graph API). Só é usado quando `to` é
  // `undefined`; com `to` definido (mesmo vazio) o corpo é exatamente o de sempre.
  recipientBsuid?: string
  text?: string
  mediaUrl?: string
  mediaType?: 'image' | 'video' | 'document' | 'audio'
  template?: MetaTemplateParams
  // Fase 3 (Bloco 2b): corpo pronto de buildMetaInteractiveMessage
  // (meta-interactive-build.ts) -- mesclado direto no payload de envio,
  // tem prioridade sobre template/mediaUrl/text quando presente (o
  // chamador nunca deve preencher mais de um desses ao mesmo tempo).
  interactiveBody?: Record<string, unknown>
}

export interface MetaSendResult {
  ok: boolean
  status: number
  rawError?: string // corpo cru do erro da Meta -- mesmo contrato do evoFetch (_shared/evolution.ts)
  waMessageId?: string // wamid, pra correlacionar recibos no webhook (Fase 3)
}

// deno-lint-ignore no-explicit-any
export async function sendViaMetaOfficial(supabase: any, params: MetaSendParams): Promise<MetaSendResult> {
  // Sem destinatário nenhum (nem `to` nem BSUID): falha aqui, antes de qualquer
  // rede -- nem o token é buscado. Com `to` definido (mesmo vazio) nada muda.
  if (params.to === undefined && !params.recipientBsuid) {
    return { ok: false, status: 0, rawError: 'Destinatário ausente: nem telefone nem BSUID informados' }
  }

  // Validação de parâmetros de template roda ANTES de qualquer chamada de
  // rede -- inclusive antes da busca do token via RPC abaixo -- pra nunca
  // gastar nem essa RPC num payload que a Meta rejeitaria de qualquer jeito.
  // Só afeta o branch de template: texto/mídia (já em produção) não tinham
  // validação prévia equivalente e continuam sem ela aqui.
  if (params.template) {
    const allParams = params.template.components.flatMap(c => [
      ...(c.parameters ?? []),
      ...(c.cards ?? []).flatMap(card => card.components.flatMap(cc => cc.parameters ?? [])),
    ])
    const validation = validateTemplateParameters(allParams)
    if (!validation.valid) {
      return { ok: false, status: 0, rawError: `Parâmetros de template inválidos: ${validation.errors.join('; ')}` }
    }
  }

  const { data: accessToken, error: tokenError } = await supabase.rpc('get_meta_token', { p_instance_id: params.instanceId })
  if (tokenError) {
    return { ok: false, status: 0, rawError: `Falha ao buscar token da Meta: ${tokenError.message ?? String(tokenError)}` }
  }
  if (!accessToken) {
    return { ok: false, status: 0, rawError: 'Token de acesso da Meta não encontrado para esta instância' }
  }

  // Telefone definido => o corpo de SEMPRE (`to`). Só sem `to` o destinatário
  // vai por BSUID: `recipient_type: "individual"` + `recipient`, sem `to`.
  const body: Record<string, unknown> = params.to !== undefined
    ? { messaging_product: 'whatsapp', to: params.to }
    : { messaging_product: 'whatsapp', recipient_type: 'individual', recipient: params.recipientBsuid }
  if (params.interactiveBody) {
    // Fase 3 (Bloco 2b): corpo pronto (montado por buildMetaInteractiveMessage)
    // -- mesclado direto na raiz do payload, ignorando text/template/mediaUrl.
    Object.assign(body, params.interactiveBody)
  } else if (params.template) {
    // Parâmetros já validados no topo da função -- aqui é só montagem do payload.
    body.type = 'template'
    body.template = {
      name: params.template.name,
      language: { code: params.template.language },
      components: params.template.components,
    }
  } else if (params.mediaUrl && params.mediaType) {
    body.type = params.mediaType
    const mediaObject: Record<string, unknown> = { link: params.mediaUrl }
    // A Graph API aceita "caption" pra image/video/document, mas NAO pra audio
    // (mensagens de audio nao tem legenda na API oficial da Meta) -- omitir
    // condicionalmente pra nao mandar um campo que a API rejeitaria/ignoraria.
    if (params.text && params.mediaType !== 'audio') {
      mediaObject.caption = params.text
    }
    body[params.mediaType] = mediaObject
  } else {
    body.type = 'text'
    body.text = { body: params.text ?? '' }
  }

  const res = await metaGraphPost(`/${encodeURIComponent(params.phoneNumberId)}/messages`, accessToken as string, body)
  if (!res.ok) {
    // res.rawBody é repassado cru de propósito -- inclusive quando prefixado
    // com "NETWORK_ERROR:" (falha de rede/timeout do nosso lado, ver
    // metaGraphPost em meta.ts). Os chamadores (trigger-processor,
    // flow-processor, send-whatsapp) passam este rawError direto pra
    // classifyMetaError, que só reconhece o prefixo se ele sobreviver até
    // aqui sem transformação -- não normalizar/truncar essa string.
    return { ok: false, status: res.status, rawError: res.rawBody }
  }

  let waMessageId: string | undefined
  try {
    const parsed = JSON.parse(res.rawBody) as { messages?: Array<{ id?: string }> }
    waMessageId = parsed.messages?.[0]?.id
  } catch {
    // corpo de sucesso sem JSON parseável -- inesperado, mas não é falha de envio
  }

  return { ok: true, status: res.status, waMessageId }
}

export interface MarkAsReadResult {
  ok: boolean
  status: number
  rawError?: string
}

// Marca uma mensagem recebida como lida (check azul duplo) — equivalente
// Meta do `PUT /chat/markMessageAsRead/{instance}` da Evolution
// (whatsapp-webhook/index.ts:673-708). messageId é o wamid da mensagem
// INBOUND que chegou no webhook (não o wamid de uma mensagem que nós enviamos).
// deno-lint-ignore no-explicit-any
export async function markMetaMessageAsRead(supabase: any, instanceId: string, phoneNumberId: string, messageId: string): Promise<MarkAsReadResult> {
  const { data: accessToken, error: tokenError } = await supabase.rpc('get_meta_token', { p_instance_id: instanceId })
  if (tokenError || !accessToken) {
    return { ok: false, status: 0, rawError: tokenError ? tokenError.message ?? String(tokenError) : 'Token de acesso da Meta não encontrado' }
  }
  const res = await metaGraphPost(`/${encodeURIComponent(phoneNumberId)}/messages`, accessToken as string, {
    messaging_product: 'whatsapp',
    status: 'read',
    message_id: messageId,
  })
  return { ok: res.ok, status: res.status, rawError: res.ok ? undefined : res.rawBody }
}
