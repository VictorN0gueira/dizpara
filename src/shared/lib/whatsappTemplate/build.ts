// src/shared/lib/whatsappTemplate/build.ts
//
// Espelho frontend de supabase/functions/_shared/whatsapp/template-build.ts.
//
// Monta o `components` cru a partir de um ParsedTemplate editável (usado
// pelo estúdio, Bloco 4, antes de submeter/editar na Meta). Ordem SEMPRE
// HEADER -> BODY -> FOOTER -> BUTTONS (a Meta é sensível à ordem) e, dentro
// de BUTTONS, QUICK_REPLY vem antes de URL/PHONE_NUMBER/COPY_CODE -- blocos
// contíguos por tipo, nunca intercalados (documentação oficial: "QR e CTA
// em blocos contíguos"). unknownComponents (de um template importado que o
// parser não modelou) são reanexados no fim, intactos.

import type { MetaRawComponent, ParsedButton, ParsedCard, ParsedTemplate } from './types'

function buildButtonRaw(b: ParsedButton): Record<string, unknown> {
  switch (b.kind) {
    case 'QUICK_REPLY': return { type: 'QUICK_REPLY', text: b.text }
    case 'URL': return { type: 'URL', text: b.text, url: b.url, ...(b.hasVariable ? { example: ['exemplo'] } : {}) }
    case 'PHONE_NUMBER': return { type: 'PHONE_NUMBER', text: b.text, phone_number: b.phoneNumber }
    case 'COPY_CODE': return { type: 'COPY_CODE', text: b.text, example: b.example[0] ?? '' }
  }
}

// QUICK_REPLY primeiro, depois URL/PHONE_NUMBER/COPY_CODE na ordem em que
// apareceram -- garante blocos contíguos mesmo se o editor permitir
// reordenar livremente na UI.
function sortButtonsContiguous(buttons: ParsedButton[]): ParsedButton[] {
  const qr = buttons.filter(b => b.kind === 'QUICK_REPLY')
  const rest = buttons.filter(b => b.kind !== 'QUICK_REPLY')
  return [...qr, ...rest]
}

function buildCardRaw(card: ParsedCard): { components: MetaRawComponent[] } {
  const components: MetaRawComponent[] = []
  if (card.header) {
    components.push({ type: 'HEADER', format: card.header.format, example: { header_handle: [card.header.exampleHandle ?? ''] } } as MetaRawComponent)
  }
  components.push({ type: 'BODY', text: card.body } as MetaRawComponent)
  if (card.buttons.length > 0) {
    components.push({ type: 'BUTTONS', buttons: sortButtonsContiguous(card.buttons).map(buildButtonRaw) } as unknown as MetaRawComponent)
  }
  return { components }
}

export function buildTemplateComponents(tpl: ParsedTemplate): unknown[] {
  const out: unknown[] = []

  if (tpl.header) {
    if (tpl.header.format === 'TEXT') {
      out.push({ type: 'HEADER', format: 'TEXT', text: tpl.header.text, ...(tpl.header.hasVariable ? { example: { header_text: ['exemplo'] } } : {}) })
    } else {
      out.push({ type: 'HEADER', format: tpl.header.format, example: { header_handle: [tpl.header.exampleHandle ?? ''] } })
    }
  }

  const bodyComponent: Record<string, unknown> = { type: 'BODY', text: tpl.body }
  if (Object.keys(tpl.bodyNamedExample).length > 0) {
    bodyComponent.example = { body_text_named_params: Object.entries(tpl.bodyNamedExample).map(([param_name, example]) => ({ param_name, example })) }
  } else if (tpl.bodyExample.length > 0) {
    bodyComponent.example = { body_text: [tpl.bodyExample] }
  }
  out.push(bodyComponent)

  if (tpl.footer) out.push({ type: 'FOOTER', text: tpl.footer })

  if (tpl.isCarousel) {
    out.push({ type: 'CAROUSEL', cards: tpl.cards.map(buildCardRaw) })
  } else if (tpl.buttons.length > 0) {
    out.push({ type: 'BUTTONS', buttons: sortButtonsContiguous(tpl.buttons).map(buildButtonRaw) })
  }

  out.push(...tpl.unknownComponents)
  return out
}
