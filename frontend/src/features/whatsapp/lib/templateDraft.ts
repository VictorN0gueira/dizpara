// src/features/whatsapp/lib/templateDraft.ts
//
// Estado do estúdio de templates = um ParsedTemplate (MESMO modelo do
// módulo puro do Bloco 2a) + os paths de mídia ainda não resolvidos pela
// Meta (media_assets -- só vira header_handle de verdade no submit/edit,
// resolvido pelo backend via Resumable Upload API, Bloco 4a). Gerenciado
// por um reducer puro pra ser testável sem montar o componente inteiro.

import type { ParsedTemplate, ParsedButton, ParsedCard } from '@/shared/lib/whatsappTemplate/types'

export interface TemplateMediaAssetsDraft {
  header?: string // path no bucket whatsapp-template-media
  headerPreviewUrl?: string // signed URL só pra exibir no preview local (nunca mandado pro backend)
  cards?: (string | undefined)[]
  cardsPreviewUrls?: (string | undefined)[]
}

export interface TemplateDraftState {
  draft: ParsedTemplate
  mediaAssets: TemplateMediaAssetsDraft
}

export function emptyDraft(): TemplateDraftState {
  return {
    draft: { header: null, body: '', bodyExample: [], bodyNamedExample: {}, footer: null, buttons: [], isCarousel: false, cards: [], unknownComponents: [] },
    mediaAssets: {},
  }
}

export type TemplateDraftAction =
  | { type: 'load'; state: TemplateDraftState }
  | { type: 'setHeaderFormat'; format: 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT' | null }
  | { type: 'setHeaderText'; text: string; hasVariable: boolean }
  | { type: 'setHeaderMedia'; path: string; previewUrl: string }
  | { type: 'setBody'; text: string }
  | { type: 'setBodyExample'; example: string[] }
  | { type: 'setFooter'; text: string | null }
  | { type: 'addButton'; button: ParsedButton }
  | { type: 'updateButton'; index: number; button: ParsedButton }
  | { type: 'removeButton'; index: number }
  | { type: 'setIsCarousel'; value: boolean }
  | { type: 'addCard' }
  | { type: 'removeCard'; index: number }
  | { type: 'updateCard'; index: number; card: ParsedCard }
  | { type: 'setCardMedia'; index: number; path: string; previewUrl: string }
  | { type: 'addCarouselButton'; button: ParsedButton }
  | { type: 'removeCarouselButton'; index: number }

const EMPTY_CARD: ParsedCard = { header: null, body: '', buttons: [] }

export function templateDraftReducer(state: TemplateDraftState, action: TemplateDraftAction): TemplateDraftState {
  switch (action.type) {
    case 'load':
      return action.state

    case 'setHeaderFormat': {
      if (!action.format) return { ...state, draft: { ...state.draft, header: null }, mediaAssets: { ...state.mediaAssets, header: undefined, headerPreviewUrl: undefined } }
      if (action.format === 'TEXT') return { ...state, draft: { ...state.draft, header: { format: 'TEXT', text: '', hasVariable: false } } }
      return { ...state, draft: { ...state.draft, header: { format: action.format } } }
    }

    case 'setHeaderText':
      if (state.draft.header?.format !== 'TEXT') return state
      return { ...state, draft: { ...state.draft, header: { format: 'TEXT', text: action.text, hasVariable: action.hasVariable } } }

    case 'setHeaderMedia': {
      const header = state.draft.header
      if (!header || header.format === 'TEXT') return state
      return {
        draft: { ...state.draft, header: { ...header, exampleHandle: undefined } },
        mediaAssets: { ...state.mediaAssets, header: action.path, headerPreviewUrl: action.previewUrl },
      }
    }

    case 'setBody':
      return { ...state, draft: { ...state.draft, body: action.text } }

    case 'setBodyExample':
      return { ...state, draft: { ...state.draft, bodyExample: action.example } }

    case 'setFooter':
      return { ...state, draft: { ...state.draft, footer: action.text } }

    case 'addButton':
      return { ...state, draft: { ...state.draft, buttons: [...state.draft.buttons, action.button] } }

    case 'updateButton':
      return { ...state, draft: { ...state.draft, buttons: state.draft.buttons.map((b, i) => i === action.index ? action.button : b) } }

    case 'removeButton':
      return { ...state, draft: { ...state.draft, buttons: state.draft.buttons.filter((_, i) => i !== action.index) } }

    case 'setIsCarousel':
      if (action.value === state.draft.isCarousel) return state
      return action.value
        ? { draft: { ...state.draft, isCarousel: true, buttons: [], cards: [EMPTY_CARD, EMPTY_CARD] }, mediaAssets: { ...state.mediaAssets, cards: [undefined, undefined], cardsPreviewUrls: [undefined, undefined] } }
        : { draft: { ...state.draft, isCarousel: false, cards: [] }, mediaAssets: { ...state.mediaAssets, cards: undefined, cardsPreviewUrls: undefined } }

    case 'addCard': {
      if (state.draft.cards.length >= 10) return state
      return {
        draft: { ...state.draft, cards: [...state.draft.cards, EMPTY_CARD] },
        mediaAssets: {
          ...state.mediaAssets,
          cards: [...(state.mediaAssets.cards ?? []), undefined],
          cardsPreviewUrls: [...(state.mediaAssets.cardsPreviewUrls ?? []), undefined],
        },
      }
    }

    case 'removeCard': {
      if (state.draft.cards.length <= 2) return state
      return {
        draft: { ...state.draft, cards: state.draft.cards.filter((_, i) => i !== action.index) },
        mediaAssets: {
          ...state.mediaAssets,
          cards: (state.mediaAssets.cards ?? []).filter((_, i) => i !== action.index),
          cardsPreviewUrls: (state.mediaAssets.cardsPreviewUrls ?? []).filter((_, i) => i !== action.index),
        },
      }
    }

    case 'updateCard':
      return { ...state, draft: { ...state.draft, cards: state.draft.cards.map((c, i) => i === action.index ? action.card : c) } }

    case 'setCardMedia': {
      const cards = [...(state.mediaAssets.cards ?? [])]
      const previewUrls = [...(state.mediaAssets.cardsPreviewUrls ?? [])]
      cards[action.index] = action.path
      previewUrls[action.index] = action.previewUrl
      const draftCards = state.draft.cards.map((c, i) => i === action.index && c.header ? { ...c, header: { ...c.header, exampleHandle: undefined } } : c)
      return { draft: { ...state.draft, cards: draftCards }, mediaAssets: { ...state.mediaAssets, cards, cardsPreviewUrls: previewUrls } }
    }

    case 'addCarouselButton': {
      if (state.draft.cards.some(c => c.buttons.length >= 2)) return state
      return { ...state, draft: { ...state.draft, cards: state.draft.cards.map(c => ({ ...c, buttons: [...c.buttons, action.button] })) } }
    }

    case 'removeCarouselButton':
      return { ...state, draft: { ...state.draft, cards: state.draft.cards.map(c => ({ ...c, buttons: c.buttons.filter((_, i) => i !== action.index) })) } }

    default:
      return state
  }
}
