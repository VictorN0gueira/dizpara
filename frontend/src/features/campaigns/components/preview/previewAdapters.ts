// src/features/campaigns/components/preview/previewAdapters.ts
//
// 3 adaptadores PUROS -- nunca interpolam variável ({nome} etc.), só
// transformam FORMA. `bodyOverride` é o texto JÁ resolvido por quem chama
// (via interpolateVars ou resolveTemplatePreviewText) -- sem isso, o
// adaptador usa o texto cru do modelo de origem (com {{1}}/{nome} visíveis,
// aceitável como fallback mas nunca o caminho preferido num call site real).

import type { ParsedTemplate, ParsedButton as TemplateParsedButton } from '@/shared/lib/whatsappTemplate/types'
import type { InteractiveMessage, InteractiveButton, CarouselCard as InteractiveCarouselCard } from '@/shared/lib/interactive/types'
import type { PreviewMessage, PreviewHeader, PreviewButton, PreviewCard } from './previewTypes'

function templateButtonToPreview(b: TemplateParsedButton): PreviewButton {
  switch (b.kind) {
    case 'QUICK_REPLY': return { kind: 'reply', label: b.text }
    case 'URL': return { kind: 'url', label: b.text }
    case 'PHONE_NUMBER': return { kind: 'phone', label: b.text }
    case 'COPY_CODE': return { kind: 'copy', label: b.text }
  }
}

function interactiveButtonToPreview(b: InteractiveButton): PreviewButton {
  switch (b.kind) {
    case 'reply': return { kind: 'reply', label: b.label }
    case 'url': return { kind: 'url', label: b.label }
    case 'copy': return { kind: 'copy', label: b.label }
    // PIX não tem representação visual própria no preview ainda (é
    // Evolution-only, botão real da Meta não existe) -- mostrado como
    // botão genérico pra nunca "sumir calado" da tela.
    case 'pix': return { kind: 'reply', label: b.label }
  }
}

function mediaHeaderFromExampleHandle(format: 'IMAGE' | 'VIDEO' | 'DOCUMENT', exampleHandle: string | undefined): PreviewHeader {
  if (format === 'VIDEO') return { kind: 'video' }
  if (format === 'DOCUMENT') return { kind: 'document' }
  return { kind: 'image', url: exampleHandle ?? null }
}

export function fromTemplate(
  parsed: ParsedTemplate,
  bodyOverride?: string,
  headerMediaUrlOverride?: string,
  cardMediaUrlOverrides?: (string | undefined)[],
): PreviewMessage {
  const body = bodyOverride ?? parsed.body

  if (parsed.isCarousel) {
    return {
      kind: 'carousel',
      body,
      cards: parsed.cards.map((card, i): PreviewCard => ({
        header: card.header ? mediaHeaderFromExampleHandle(card.header.format, cardMediaUrlOverrides?.[i] ?? card.header.exampleHandle) : null,
        body: card.body,
        buttons: card.buttons.map(templateButtonToPreview),
      })),
    }
  }

  const header: PreviewHeader | null = parsed.header
    ? parsed.header.format === 'TEXT'
      // Achado do Bloco 2a: ParsedTemplate não guarda valor de exemplo pro
      // header de TEXTO (só body tem bodyExample/bodyNamedExample) --
      // mostra placeholder genérico quando há variável, mesma convenção
      // de buildTemplateComponents ao montar o exemplo pro submit.
      ? { kind: 'text', text: parsed.header.hasVariable ? parsed.header.text.replace(/\{\{1\}\}/, '[exemplo]') : parsed.header.text }
      : mediaHeaderFromExampleHandle(parsed.header.format, headerMediaUrlOverride ?? parsed.header.exampleHandle)
    : null

  return { kind: 'bubble', header, body, footer: parsed.footer, buttons: parsed.buttons.map(templateButtonToPreview) }
}

export function fromInteractive(msg: InteractiveMessage, bodyOverride?: string): PreviewMessage {
  const body = bodyOverride ?? msg.fallbackText ?? ''

  if (msg.kind === 'carousel') {
    const cards = msg.carousel?.cards ?? []
    return {
      kind: 'carousel',
      body,
      cards: cards.map((card: InteractiveCarouselCard): PreviewCard => ({
        header: card.videoUrl && !card.imageUrl ? { kind: 'video' } : { kind: 'image', url: card.imageUrl || null },
        body: card.body,
        buttons: card.buttons.map(interactiveButtonToPreview),
      })),
    }
  }

  if (msg.kind === 'list') {
    const list = msg.list
    return {
      kind: 'list',
      body,
      footer: msg.footer ?? null,
      buttonText: list?.buttonText ?? '',
      sections: (list?.sections ?? []).map(s => ({
        title: s.title,
        rows: s.rows.map(r => ({ title: r.title, description: r.description })),
      })),
    }
  }

  if (msg.kind === 'location') {
    const loc = msg.location
    return { kind: 'location', latitude: loc?.latitude ?? 0, longitude: loc?.longitude ?? 0, name: loc?.name, address: loc?.address }
  }

  if (msg.kind === 'contact') {
    const contacts = msg.contact?.contacts ?? []
    return { kind: 'contact', contacts: contacts.map(c => ({ fullName: c.fullName, phone: c.phone, organization: c.organization })) }
  }

  // reply | cta | pix | poll -- todos viram bolha com botões. Enquete não
  // tem representação visual própria ainda: as opções aparecem como
  // "botões" de resposta (aproximação aceitável, nunca "some calada").
  const isPoll = msg.kind === 'poll'
  const buttons = isPoll
    ? (msg.poll?.options ?? []).map((o): PreviewButton => ({ kind: 'reply', label: o.text }))
    : (msg.buttons ?? []).map(interactiveButtonToPreview)
  return {
    kind: 'bubble',
    header: msg.title ? { kind: 'text', text: msg.title } : null,
    body: isPoll ? (msg.poll?.question ?? body) : body,
    footer: msg.footer ?? null,
    buttons,
  }
}

export function fromPlainText(body: string, media?: { url: string; type: 'image' | 'video' | 'document' | 'audio' }): PreviewMessage {
  const header: PreviewHeader | null = !media
    ? null
    : media.type === 'image' ? { kind: 'image', url: media.url }
    : media.type === 'video' ? { kind: 'video' }
    : { kind: 'document' } // document e audio (sem player no preview) caem no mesmo card genérico
  return { kind: 'bubble', header, body, footer: null, buttons: [] }
}
