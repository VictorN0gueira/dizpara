// Modelo canônico de mensagens interativas do WhatsApp (Evolution API 2.4.0-rc2).
//
// MANTER EM SINCRONIA com src/shared/lib/interactive/types.ts (mesmo padrão de espelho
// já usado em _shared/spintax.ts ↔ src/shared/lib/spintax.ts, e _shared/warmup.ts ↔
// src/shared/lib/warmup.ts). Qualquer mudança de forma aqui precisa da mudança
// equivalente lá, e vice-versa — os testes de cada lado usam a MESMA tabela
// de casos para pegar drift entre os dois.
//
// Por que um envelope plano com slots opcionais, e não uma união discriminada
// "de verdade": permite que `title`/`footer` sobrevivam à troca de tipo no
// editor sem perder o que o usuário já digitou (o composer guarda o resto no
// stash — ver switchKind em src/shared/lib/interactive/migrate.ts). `body` (o texto
// da mensagem) fica FORA deste envelope — continua em `body_text` da
// campanha/step, como hoje. Isso é o que torna a interativa aditiva: uma
// campanha de texto puro é `interactive: null` e nada no caminho de hoje muda.
//
// `v: 1` é o campo de versionamento — um leitor futuro que não reconheça a
// versão degrada pra texto em vez de quebrar.

export type InteractiveKind =
  | 'reply'
  | 'cta'
  | 'pix'
  | 'list'
  | 'carousel'
  | 'poll'
  | 'location'
  | 'contact'

export type PixKeyType = 'cpf' | 'cnpj' | 'email' | 'phone' | 'random'

export interface ReplyButton {
  kind: 'reply'
  /** Rótulo mostrado no botão — interpolável ({nome} etc). */
  label: string
  /** ID técnico enviado de volta no clique — NUNCA interpolado (chave de máquina). */
  id: string
  /** Intenção opcional que qualifica o lead direto, sem gastar cota de IA
   * (Camada 5 do contexto de IA — ver docs/superpowers/specs do probe). */
  intent?: 'interessado' | 'sem_interesse' | 'talvez' | 'falar_humano' | 'parar'
}

export interface UrlButton {
  kind: 'url'
  label: string
  /** Interpolável via applyUrl() — percent-encoding no VALOR substituído, não na URL inteira. */
  url: string
}

export interface CopyButton {
  kind: 'copy'
  label: string
  copyCode: string
}

export interface PixButton {
  kind: 'pix'
  label: string
  currency: 'BRL'
  merchantName: string
  keyType: PixKeyType
  /** Chave PIX — NUNCA interpolada (dado financeiro, não é template). */
  key: string
}

/** Botões usados em reply/carousel-por-card. CTA usa só url/copy (máx. 2 —
 * limite documentado no próprio painel da Evolution: "Máx. 2 botões CTA"). */
export type InteractiveButton = ReplyButton | UrlButton | CopyButton | PixButton

export interface ListRow {
  title: string
  description?: string
  /** NUNCA interpolado — chave de máquina que casa com o clique. */
  rowId: string
}

export interface ListSection {
  title: string
  rows: ListRow[]
}

export interface CarouselCard {
  body: string
  footer?: string
  /** Baixada pela própria Evolution — validar com isPublicHttpUrl() antes do envio (SSRF). */
  imageUrl: string
  /** Fase 3 (Bloco 2b): header de vídeo, só usado hoje pelo canal Meta
   * (Cloud API aceita header de vídeo em carrossel de template E livre;
   * Evolution não usa este campo — buildInteractivePayload ignora). */
  videoUrl?: string
  /** Cards do mesmo carrossel podem misturar tipos de botão (confirmado no probe:
   * um card com 'url', outro com 'reply', no mesmo carrossel). */
  buttons: (UrlButton | CopyButton | ReplyButton)[]
}

export interface PollOption {
  id: string
  text: string
}

export interface PollPayload {
  question: string
  options: PollOption[]
  selectableCount: number
}

export interface LocationPayload {
  latitude: number
  longitude: number
  name?: string
  address?: string
}

export interface ContactEntry {
  fullName: string
  phone: string
  organization?: string
  email?: string
}

export interface InteractiveMessage {
  v: 1
  kind: InteractiveKind
  title?: string
  footer?: string
  /** Override manual do texto de fallback — se ausente, buildFallbackText() gera um. */
  fallbackText?: string

  // Slots por kind — só o(s) relevante(s) ao `kind` atual é(são) usado(s) no envio;
  // os demais podem sobreviver órfãos num rascunho em memória (nunca persistidos —
  // ver normalizeForPersist), pra troca de tipo não perder conteúdo já preenchido.
  buttons?: InteractiveButton[]              // reply | cta | pix
  list?: { buttonText: string; sections: ListSection[] }
  carousel?: { cards: CarouselCard[] }
  poll?: PollPayload
  location?: LocationPayload
  contact?: { contacts: ContactEntry[] }
}

// ─── Limites por tipo (usados pelo validador e pela UI de contagem) ─────────
// Todas as contagens de caractere são em CODE POINTS (`[...str].length`), não
// `.length` — um emoji em "✅ Confirmar" conta 1, não 2+, senão um label de 20
// que já usa emoji estoura o limite sem o usuário perceber por quê.

export const INTERACTIVE_LIMITS = {
  titleChars: 60,
  footerChars: 60,
  bodyChars: 1024,
  reply: { minButtons: 1, maxButtons: 3, labelChars: 20 },
  cta: { minButtons: 1, maxButtons: 2, labelChars: 20 }, // "Máx. 2 botões CTA por mensagem" — texto real do painel da Evolution
  pix: { labelChars: 20, merchantNameChars: 25 },
  list: {
    buttonTextChars: 20,
    minSections: 1, maxSections: 10,
    minRowsTotal: 1, maxRowsPerSection: 10,
    rowTitleChars: 24, rowDescriptionChars: 72,
  },
  carousel: { minCards: 1, maxCards: 10, maxButtonsPerCard: 2, cardBodyChars: 1024, cardFooterChars: 60 },
  poll: { questionChars: 255, minOptions: 2, maxOptions: 12 },
  contact: { minContacts: 1, maxContacts: 5 },
} as const
