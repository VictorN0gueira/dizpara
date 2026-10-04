// src/shared/lib/whatsappTemplate/types.ts
//
// Espelho frontend de supabase/functions/_shared/whatsapp/template-types.ts
// -- mesma convenção já usada por src/shared/lib/interactive/types.ts vs
// supabase/functions/_shared/interactive-types.ts. Nunca editar um sem
// replicar no outro.
//
// Tipos do `components` CRU da Graph API (o formato canônico gravado em
// whatsapp_templates.components desde a Fase 0/2) + o modelo PARSEADO que
// o resto do módulo usa internamente. Nunca confundir os dois: um
// `MetaRawComponent[]` é o que entra/sai do banco e da Meta; um
// `ParsedTemplate` é a forma conveniente pra ler/editar/validar.

export type MetaHeaderFormat = 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT'
export type MetaButtonType = 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER' | 'COPY_CODE'

export interface MetaRawHeader {
  type: 'HEADER'
  format: MetaHeaderFormat
  text?: string
  example?: { header_text?: string[]; header_handle?: string[] }
}

export interface MetaRawBody {
  type: 'BODY'
  text: string
  example?: { body_text?: string[][]; body_text_named_params?: { param_name: string; example: string }[] }
}

export interface MetaRawFooter {
  type: 'FOOTER'
  text: string
}

export interface MetaRawButton {
  type: MetaButtonType
  text: string
  url?: string
  phone_number?: string
  // COPY_CODE: a Meta aceita `example` como string OU array no envio
  // (achado ao vivo, Bloco 0) -- normalizado em parse.ts pra sempre virar
  // string[] no modelo parseado.
  example?: string | string[]
}

export interface MetaRawButtons {
  type: 'BUTTONS'
  buttons: MetaRawButton[]
}

export interface MetaRawCarouselCard {
  components: (MetaRawHeader | MetaRawBody | MetaRawButtons)[]
}

export interface MetaRawCarousel {
  type: 'CAROUSEL'
  cards: MetaRawCarouselCard[]
}

// Componente desconhecido (a Meta pode adicionar tipos novos no futuro) --
// parse.ts preserva esses componentes tal como vieram, nunca descarta.
export interface MetaRawUnknownComponent {
  type: string
  [key: string]: unknown
}

export type MetaRawComponent =
  | MetaRawHeader | MetaRawBody | MetaRawFooter | MetaRawButtons | MetaRawCarousel | MetaRawUnknownComponent

// ---------------------------------------------------------------------------
// Modelo parseado -- forma conveniente pra ler/editar/validar. Sempre
// reconstruível de volta pro array cru via build.ts (round-trip).
// ---------------------------------------------------------------------------

export type ParsedButton =
  | { kind: 'QUICK_REPLY'; text: string }
  | { kind: 'URL'; text: string; url: string; hasVariable: boolean }
  | { kind: 'PHONE_NUMBER'; text: string; phoneNumber: string }
  | { kind: 'COPY_CODE'; text: string; example: string[] }

export interface ParsedCard {
  header: { format: 'IMAGE' | 'VIDEO'; exampleHandle?: string } | null
  body: string
  buttons: ParsedButton[]
}

export interface ParsedTemplate {
  header: (
    | { format: 'TEXT'; text: string; hasVariable: boolean }
    | { format: 'IMAGE' | 'VIDEO' | 'DOCUMENT'; exampleHandle?: string }
  ) | null
  body: string
  bodyExample: string[] // POSITIONAL: exemplos na ordem {{1}},{{2}}...; NAMED: vazio (ver bodyNamedExample)
  bodyNamedExample: Record<string, string> // NAMED: {{nome}} -> "Maria"
  footer: string | null
  buttons: ParsedButton[]
  isCarousel: boolean
  cards: ParsedCard[]
  // Componentes que o parser não reconheceu -- preservados intactos pra
  // build.ts devolver exatamente como vieram (nunca perder dado da Meta
  // por um tipo novo que ainda não modelamos).
  unknownComponents: MetaRawUnknownComponent[]
}
