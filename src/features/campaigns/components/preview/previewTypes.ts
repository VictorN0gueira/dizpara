// src/features/campaigns/components/preview/previewTypes.ts
//
// Modelo ÚNICO que os componentes de preview sabem renderizar -- os 3
// modelos de dado reais do projeto (texto+mídia solta da campanha,
// ParsedTemplate do Bloco 2a, InteractiveMessage já existente) são
// traduzidos pra isto via previewAdapters.ts (fromPlainText/fromTemplate/
// fromInteractive). Nunca confundir: isto é só forma de EXIBIÇÃO, não é
// persistido em lugar nenhum.

export type PreviewHeader =
  | { kind: 'text'; text: string }
  | { kind: 'image'; url: string | null } // url null = sem valor resolvido ainda -> mostra placeholder
  | { kind: 'video' } // vídeo é SEMPRE placeholder no preview (decisão do plano macro -- CSP sem media-src dedicado)
  | { kind: 'document'; filename?: string }

export type PreviewButtonKind = 'reply' | 'url' | 'phone' | 'copy'
export interface PreviewButton {
  kind: PreviewButtonKind
  label: string
}

export interface PreviewCard {
  header: PreviewHeader | null
  body: string
  buttons: PreviewButton[]
}

export interface PreviewBubble {
  kind: 'bubble'
  header: PreviewHeader | null
  body: string
  footer: string | null
  buttons: PreviewButton[]
}

export interface PreviewCarousel {
  kind: 'carousel'
  body: string
  cards: PreviewCard[]
}

export interface PreviewListRow {
  title: string
  description?: string
}
export interface PreviewListSection {
  title: string
  rows: PreviewListRow[]
}
export interface PreviewList {
  kind: 'list'
  body: string
  footer: string | null
  buttonText: string
  sections: PreviewListSection[]
}

export interface PreviewLocation {
  kind: 'location'
  latitude: number
  longitude: number
  name?: string
  address?: string
}

export interface PreviewContactEntry {
  fullName: string
  phone: string
  organization?: string
}
export interface PreviewContact {
  kind: 'contact'
  contacts: PreviewContactEntry[]
}

export type PreviewMessage = PreviewBubble | PreviewCarousel | PreviewList | PreviewLocation | PreviewContact
