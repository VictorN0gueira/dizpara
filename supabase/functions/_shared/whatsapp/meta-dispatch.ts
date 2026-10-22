// supabase/functions/_shared/whatsapp/meta-dispatch.ts
//
// Roteamento único de envio Meta pelos 3 modos (message_mode, migration 531)
// -- substitui os 2 ramos quase-idênticos que existiam em
// send-whatsapp/index.ts (linhas ~1658-1745 e ~2663-2725 antes desta task).
// 'template': exige template aprovado + mesma WABA, nunca checa janela de
// 24h (é o único jeito de mandar mensagem business-initiated). 'free': só
// dentro da janela de 24h -- fora, erro sintético 131047 (mesmo contrato que
// classifyMetaError já reconhece). 'combined': tenta 'free' quando dentro da
// janela, mas se a Meta responder 131047 mesmo assim (corrida: a janela
// fechou entre a checagem local e o envio de verdade), cai pro caminho
// 'template' NA MESMA chamada -- evita que o lead fique sem receber nada só
// por um instante de corrida.
import { parseTemplateComponents } from './template-parse.ts'
import { buildTemplateSendComponents } from './template-send.ts'
import { defaultBindings, type TemplateBindings } from './template-bindings.ts'
import { buildMetaInteractiveMessage } from './meta-interactive-build.ts'
import { classifyMetaError } from './meta-errors.ts'
import { sendViaMetaOfficial, type MetaSendResult, type MetaTemplateParams } from './provider.ts'
import { resolveSendTimeMedia } from './template-send-media.ts'
import { isWithin24hWindow } from './window-check.ts'
import { phoneFingerprint } from '../wa-duplicate-phone.ts'
import type { MessageMode } from './message-mode.ts'
import type { MessageVarsLead } from '../message-vars.ts'
import type { InteractiveMessage } from '../interactive-types.ts'

export interface OfficialTemplateRow {
  name: string
  language: string
  parameter_format: 'NAMED' | 'POSITIONAL'
  components: unknown[]
  media_assets: { header?: string; cards?: string[] } | null
}

export interface DispatchMetaMessageParams {
  // deno-lint-ignore no-explicit-any
  supabase: any
  mode: MessageMode
  instanceId: string
  phoneNumberId: string
  // Destinatário: telefone OU BSUID (Task 21 do plano BSUID). Com `to` o envio é
  // exatamente o de sempre; `recipientBsuid` só vale sem `to` (lead sem telefone) --
  // com os dois, o telefone vence (nunca mandar os dois).
  to?: string
  recipientBsuid?: string
  // Número conectado à instância remetente (whatsapp_instances.display_phone_number)
  // -- usado só pra detectar auto-envio (destinatário === a própria instância)
  // antes de chamar a Meta. Opcional: sem ele, a guarda simplesmente não roda.
  ownPhoneNumber?: string | null
  lead: MessageVarsLead
  leadId?: string
  officialTemplate?: OfficialTemplateRow
  templateBindings?: TemplateBindings | null
  freeText?: string
  freeMediaUrl?: string
  freeMediaType?: 'image' | 'video' | 'document' | 'audio'
  interactive?: InteractiveMessage
  // Divergência do plano (achado ao vivo escrevendo esta task): o plano
  // original incluía um campo `appId` "pra uploadMediaViaPhoneEndpoint via
  // resolveSendTimeMedia", mas resolveSendTimeMedia (template-send-media.ts)
  // só recebe phoneNumberId/accessToken -- nunca appId (appId só é usado por
  // resumableUpload, o fluxo de CRIAÇÃO de template, não o de ENVIO). Campo
  // removido por YAGNI: não há nada que o consuma hoje.
}

export interface DispatchMetaMessageResult {
  result: MetaSendResult
  variant: 'template' | 'free'
  renderedText: string // texto real mandado -- pra recordOutbound gravar em whatsapp_messages.body em vez do body_text da campanha
}

async function sendTemplate(p: DispatchMetaMessageParams, accessTokenForMedia: string): Promise<DispatchMetaMessageResult> {
  if (!p.officialTemplate) {
    return { result: { ok: false, status: 0, rawError: 'Template não resolvido -- não deveria acontecer, o gate em send-whatsapp já deveria ter barrado antes' }, variant: 'template', renderedText: '' }
  }
  const tpl = parseTemplateComponents(p.officialTemplate.components)
  const bindings = p.templateBindings ?? defaultBindings(tpl)
  const media = await resolveSendTimeMedia(p.supabase, tpl, p.officialTemplate.media_assets ?? {}, p.phoneNumberId, accessTokenForMedia)
  const { components, renderedText } = buildTemplateSendComponents(tpl, bindings, p.lead, media)
  const templateParams: MetaTemplateParams = { name: p.officialTemplate.name, language: p.officialTemplate.language, components }
  const result = await sendViaMetaOfficial(p.supabase, { instanceId: p.instanceId, phoneNumberId: p.phoneNumberId, to: p.to, recipientBsuid: p.recipientBsuid, template: templateParams })
  return { result, variant: 'template', renderedText }
}

async function sendFree(p: DispatchMetaMessageParams): Promise<DispatchMetaMessageResult> {
  const within = await isWithin24hWindow(p.supabase, p.instanceId, p.to, p.leadId, p.recipientBsuid)
  if (!within) {
    return {
      result: { ok: false, status: 0, rawError: JSON.stringify({ error: { code: 131047, message: 'Message failed to send because more than 24 hours have passed since the customer last replied to this number.' } }) },
      variant: 'free',
      renderedText: p.freeText ?? '',
    }
  }
  if (p.interactive) {
    const body = buildMetaInteractiveMessage(p.interactive, p.freeText ?? '')
    const result = await sendViaMetaOfficial(p.supabase, { instanceId: p.instanceId, phoneNumberId: p.phoneNumberId, to: p.to, recipientBsuid: p.recipientBsuid, interactiveBody: body })
    return { result, variant: 'free', renderedText: p.freeText ?? '' }
  }
  const result = await sendViaMetaOfficial(p.supabase, {
    instanceId: p.instanceId, phoneNumberId: p.phoneNumberId, to: p.to, recipientBsuid: p.recipientBsuid,
    text: p.freeText, mediaUrl: p.freeMediaUrl, mediaType: p.freeMediaType,
  })
  return { result, variant: 'free', renderedText: p.freeText ?? '' }
}

export async function dispatchMetaMessage(p: DispatchMetaMessageParams, accessTokenForMedia: string): Promise<DispatchMetaMessageResult> {
  // Auto-envio: achado real (2026-10-21) -- mandar template pro mesmo número
  // conectado à instância devolve só "(#100) Invalid parameter" (OAuthException)
  // genérico da Graph API, sem subcódigo, indistinguível de qualquer outra
  // causa de 'unknown' (ver meta-errors.ts). Detectar ANTES de gastar a
  // chamada de rede evita 4 tentativas idênticas fadadas a falhar (era
  // tratado como 'unknown', que é transitório/retry-eligible) e dá uma
  // mensagem que explica o motivo real. phoneFingerprint (wa-duplicate-phone.ts)
  // já resolve a ambiguidade do 9º dígito do celular brasileiro -- comparação
  // textual direta entre `to` (normalizado 55DDNNNNNNNNN) e `display_phone_number`
  // (formatado "+55 81 8445-1243") daria falso negativo.
  if (p.to && p.ownPhoneNumber) {
    const toFp = phoneFingerprint(p.to)
    const ownFp = phoneFingerprint(p.ownPhoneNumber)
    if (toFp && ownFp && toFp === ownFp) {
      const blocked: MetaSendResult = {
        ok: false,
        status: 0,
        rawError: 'SELF_SEND_BLOCKED: destinatário é o mesmo número conectado à instância remetente',
      }
      return { result: blocked, variant: p.mode === 'free' ? 'free' : 'template', renderedText: p.freeText ?? '' }
    }
  }
  if (p.mode === 'template') return sendTemplate(p, accessTokenForMedia)
  if (p.mode === 'free') return sendFree(p)

  // combined: tenta livre primeiro; se a janela já estava fechada OU se a
  // Meta recusar por 131047 na hora H (corrida), cai pro template.
  const freeAttempt = await sendFree(p)
  if (freeAttempt.result.ok) return freeAttempt
  if (classifyMetaError(freeAttempt.result.rawError ?? '') === 'outside_24h_window') {
    return sendTemplate(p, accessTokenForMedia)
  }
  return freeAttempt
}
