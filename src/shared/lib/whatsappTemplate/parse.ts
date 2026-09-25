// src/shared/lib/whatsappTemplate/parse.ts
//
// Espelho frontend de supabase/functions/_shared/whatsapp/template-parse.ts.
//
// Le o `components` CRU da Graph API (vindo do banco ou de um GET de sync)
// e monta o modelo parseado (types.ts). TOLERANTE por design: componente
// com type desconhecido ou campo faltando nunca lança -- vira leitura
// degradada (unknownComponents) ou slot vazio, porque este parser roda
// sobre dado de fora (Meta pode mudar o shape, sync pode trazer template
// criado direto no WhatsApp Manager com algo que a UI do DizPara nunca
// gerou).

import type {
  MetaRawComponent, MetaRawButton, ParsedButton, ParsedCard, ParsedTemplate,
} from './types'

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

// COPY_CODE.example vem como string OU string[] dependendo de quem criou o
// template (achado ao vivo, Bloco 0: nós mandamos string na criação, a Meta
// devolve array no GET) -- normaliza sempre pra string[].
function normalizeExample(example: string | string[] | undefined): string[] {
  if (!example) return []
  return Array.isArray(example) ? example : [example]
}

function parseButton(raw: MetaRawButton): ParsedButton | null {
  switch (raw.type) {
    case 'QUICK_REPLY':
      return { kind: 'QUICK_REPLY', text: raw.text }
    case 'URL':
      return { kind: 'URL', text: raw.text, url: raw.url ?? '', hasVariable: /\{\{\d+\}\}/.test(raw.url ?? '') }
    case 'PHONE_NUMBER':
      return { kind: 'PHONE_NUMBER', text: raw.text, phoneNumber: raw.phone_number ?? '' }
    case 'COPY_CODE':
      return { kind: 'COPY_CODE', text: raw.text, example: normalizeExample(raw.example) }
    default:
      return null // botão de tipo desconhecido -- perdido silenciosamente aqui, mas o componente BUTTONS inteiro nunca é (ver unknownComponents se o array de botões vier vazio/inválido)
  }
}

function parseCardComponents(components: unknown[]): ParsedCard {
  const card: ParsedCard = { header: null, body: '', buttons: [] }
  for (const c of components) {
    if (!isRecord(c)) continue
    if (c.type === 'HEADER' && (c.format === 'IMAGE' || c.format === 'VIDEO')) {
      const example = isRecord(c.example) ? c.example as Record<string, unknown> : undefined
      const handleArr = example?.header_handle
      card.header = {
        format: c.format,
        exampleHandle: Array.isArray(handleArr) && typeof handleArr[0] === 'string' ? handleArr[0] : undefined,
      }
    } else if (c.type === 'BODY' && typeof c.text === 'string') {
      card.body = c.text
    } else if (c.type === 'BUTTONS' && Array.isArray(c.buttons)) {
      card.buttons = (c.buttons as MetaRawButton[]).map(parseButton).filter((b): b is ParsedButton => b !== null)
    }
  }
  return card
}

export function parseTemplateComponents(components: unknown[]): ParsedTemplate {
  const result: ParsedTemplate = {
    header: null, body: '', bodyExample: [], bodyNamedExample: {}, footer: null,
    buttons: [], isCarousel: false, cards: [], unknownComponents: [],
  }
  if (!Array.isArray(components)) return result

  for (const raw of components as MetaRawComponent[]) {
    if (!isRecord(raw) || typeof raw.type !== 'string') continue

    if (raw.type === 'HEADER') {
      const format = raw.format
      if (format === 'TEXT' && typeof raw.text === 'string') {
        result.header = { format: 'TEXT', text: raw.text, hasVariable: /\{\{1\}\}/.test(raw.text) }
      } else if (format === 'IMAGE' || format === 'VIDEO' || format === 'DOCUMENT') {
        const example = isRecord(raw.example) ? raw.example as Record<string, unknown> : undefined
        const handleArr = example?.header_handle
        result.header = {
          format,
          exampleHandle: Array.isArray(handleArr) && typeof handleArr[0] === 'string' ? handleArr[0] : undefined,
        }
      } else {
        result.unknownComponents.push(raw as unknown as Record<string, unknown> & { type: string })
      }
      continue
    }

    if (raw.type === 'BODY' && typeof raw.text === 'string') {
      result.body = raw.text
      const example = isRecord(raw.example) ? raw.example as Record<string, unknown> : undefined
      const positional = example?.body_text
      if (Array.isArray(positional) && Array.isArray(positional[0])) {
        result.bodyExample = positional[0] as string[]
      }
      const named = example?.body_text_named_params
      if (Array.isArray(named)) {
        for (const n of named) {
          if (isRecord(n) && typeof n.param_name === 'string' && typeof n.example === 'string') {
            result.bodyNamedExample[n.param_name] = n.example
          }
        }
      }
      continue
    }

    if (raw.type === 'FOOTER' && typeof raw.text === 'string') {
      result.footer = raw.text
      continue
    }

    if (raw.type === 'BUTTONS' && Array.isArray((raw as { buttons?: unknown }).buttons)) {
      result.buttons = ((raw as unknown as { buttons: MetaRawButton[] }).buttons)
        .map(parseButton).filter((b): b is ParsedButton => b !== null)
      continue
    }

    if (raw.type === 'CAROUSEL' && Array.isArray((raw as { cards?: unknown }).cards)) {
      result.isCarousel = true
      result.cards = ((raw as unknown as { cards: { components: unknown[] }[] }).cards)
        .map(card => parseCardComponents(Array.isArray(card?.components) ? card.components : []))
      continue
    }

    // Type reconhecido mas com shape inesperado, ou type totalmente
    // desconhecido -- preservado intacto, nunca descartado.
    result.unknownComponents.push(raw as unknown as Record<string, unknown> & { type: string })
  }

  return result
}
