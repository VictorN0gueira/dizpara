// src/shared/lib/interactive/meta.ts
//
// Espelho combinado de supabase/functions/_shared/whatsapp/{meta-interactive-limits,
// meta-interactive-validate,meta-interactive-build}.ts -- um arquivo só no
// frontend porque nenhum consumidor frontend precisa importar as 3 peças
// separadamente (mesmo padrão de outros espelhos deste diretório).
//
// MANTER EM SINCRONIA com os 3 arquivos backend acima -- os testes de cada
// lado usam a MESMA tabela de casos pra pegar drift entre os dois.

import type { InteractiveKind, InteractiveMessage, ReplyButton, UrlButton, CopyButton, CarouselCard } from './types'
import type { ValidationIssue } from './validate'

// ─── Limites (espelho de meta-interactive-limits.ts) ────────────────────────

export const META_INTERACTIVE_LIMITS = {
  footerChars: 60, // mesmo valor documentado oficialmente pra `interactive.footer.text`
  bodyChars: 1024,
  reply: { minButtons: 1, maxButtons: 3, labelChars: 20 }, // confirmado ao vivo (F1: 3 botões aceitos)
  cta: { maxButtons: 1, labelChars: 20 }, // Meta livre só aceita 1 cta_url e NUNCA copy_code (confirmado ao vivo F3 + doc oficial) -- diferente da Evolution, que aceita até 2 (url OU copy)
  list: {
    buttonTextChars: 20,
    minSections: 1, maxSections: 10,
    // Achado do plano macro: a Meta limita o TOTAL de linhas somando todas
    // as seções a 10 -- diferente da Evolution, que limita por SEÇÃO (até
    // 10 seções x 10 linhas = 100 linhas possíveis). Confirmado ao vivo só
    // com 3 linhas (F2, abaixo do teto) -- o teto de 10 é documentação
    // oficial, não testado no limite exato.
    minRowsTotal: 1, maxRowsTotal: 10,
    rowTitleChars: 24, rowDescriptionChars: 72,
  },
  carousel: {
    minCards: 2, maxCards: 10, // mínimo confirmado ao vivo (F4/F5 com 2 cards); máximo é documentação oficial
    // Confirmado ao vivo: F4 usou só botão cta_url em AMBOS os cards, F5
    // usou só quick_reply em AMBOS -- nunca testamos misturar tipos nem
    // mais de 1 botão por card. Ficar conservador até novo spike.
    maxButtonsPerCard: 1,
    uniformButtonKind: true,
    cardBodyChars: 160, // ⚠️ não confirmado ao vivo -- valor do plano macro ("GA a confirmar" na doc oficial)
  },
} as const

// Kinds que a Meta simplesmente não suporta em NENHUMA forma (livre ou
// template) -- decisão de produto do plano macro da Fase 3 ("PIX e
// Enquete escondidos no canal Meta"): PIX exigiria código dinâmico via
// PSP (fora de escopo) e a Cloud API não tem conceito de enquete.
export const META_UNSUPPORTED_KINDS: readonly InteractiveKind[] = ['pix', 'poll']

// ─── Validação (espelho de meta-interactive-validate.ts) ────────────────────

function pushError(issues: ValidationIssue[], path: string, message: string): void {
  issues.push({ path, message, severity: 'error' })
}

function codePointLength(value: string): number {
  return [...value].length
}

function checkMaxChars(issues: ValidationIssue[], path: string, value: string | undefined, max: number, label: string): void {
  if (value && codePointLength(value) > max) {
    pushError(issues, path, `${label} excede ${max} caracteres (tem ${codePointLength(value)}).`)
  }
}

export function validateInteractiveForMeta(msg: InteractiveMessage): ValidationIssue[] {
  const issues: ValidationIssue[] = []

  if (META_UNSUPPORTED_KINDS.includes(msg.kind)) {
    const label = msg.kind === 'pix' ? 'PIX' : 'Enquete'
    pushError(issues, 'kind', `"${label}" não é suportado no canal WhatsApp Oficial (Meta) — disponível só na conexão via QR Code.`)
    return issues
  }

  checkMaxChars(issues, 'footer', msg.footer, META_INTERACTIVE_LIMITS.footerChars, 'Rodapé')

  switch (msg.kind) {
    case 'reply': {
      const buttons = (msg.buttons ?? []).filter((b): b is ReplyButton => b.kind === 'reply')
      const { minButtons, maxButtons, labelChars } = META_INTERACTIVE_LIMITS.reply
      if (buttons.length < minButtons || buttons.length > maxButtons) {
        pushError(issues, 'buttons', `Respostas rápidas exigem entre ${minButtons} e ${maxButtons} botões (tem ${buttons.length}).`)
      }
      buttons.forEach((b, i) => checkMaxChars(issues, `buttons[${i}].label`, b.label, labelChars, 'Texto do botão'))
      break
    }

    case 'cta': {
      const urlButtons = (msg.buttons ?? []).filter((b): b is UrlButton => b.kind === 'url')
      const copyButtons = (msg.buttons ?? []).filter((b): b is CopyButton => b.kind === 'copy')
      if (copyButtons.length > 0) {
        pushError(issues, 'buttons', 'Botão de copiar código não é suportado em mensagem livre da Meta — só em template aprovado.')
      }
      if (urlButtons.length !== META_INTERACTIVE_LIMITS.cta.maxButtons) {
        pushError(issues, 'buttons', `CTA livre da Meta exige exatamente ${META_INTERACTIVE_LIMITS.cta.maxButtons} botão de link (tem ${urlButtons.length}).`)
      }
      urlButtons.forEach((b, i) => checkMaxChars(issues, `buttons[${i}].label`, b.label, META_INTERACTIVE_LIMITS.cta.labelChars, 'Texto do botão'))
      break
    }

    case 'list': {
      const list = msg.list
      const lim = META_INTERACTIVE_LIMITS.list
      if (!list) { pushError(issues, 'list', 'Lista não configurada.'); break }
      checkMaxChars(issues, 'list.buttonText', list.buttonText, lim.buttonTextChars, 'Texto do botão')
      if (list.sections.length < lim.minSections || list.sections.length > lim.maxSections) {
        pushError(issues, 'list.sections', `Lista exige entre ${lim.minSections} e ${lim.maxSections} seções (tem ${list.sections.length}).`)
      }
      const totalRows = list.sections.reduce((sum, s) => sum + s.rows.length, 0)
      if (totalRows < lim.minRowsTotal || totalRows > lim.maxRowsTotal) {
        pushError(issues, 'list.sections', `Lista livre da Meta aceita entre ${lim.minRowsTotal} e ${lim.maxRowsTotal} linhas NO TOTAL somando todas as seções (tem ${totalRows}) — diferente do limite por seção da conexão via QR Code.`)
      }
      list.sections.forEach((section, si) => {
        section.rows.forEach((row, ri) => {
          checkMaxChars(issues, `list.sections[${si}].rows[${ri}].title`, row.title, lim.rowTitleChars, 'Título da linha')
          checkMaxChars(issues, `list.sections[${si}].rows[${ri}].description`, row.description, lim.rowDescriptionChars, 'Descrição da linha')
        })
      })
      break
    }

    case 'carousel': {
      const cards = msg.carousel?.cards ?? []
      const lim = META_INTERACTIVE_LIMITS.carousel
      if (cards.length < lim.minCards || cards.length > lim.maxCards) {
        pushError(issues, 'carousel.cards', `Carrossel livre da Meta exige entre ${lim.minCards} e ${lim.maxCards} cards (tem ${cards.length}).`)
      }
      const kinds = new Set(cards.flatMap(c => c.buttons.map(b => b.kind)))
      const unsupportedKinds = [...kinds].filter(k => k !== 'reply' && k !== 'url')
      if (unsupportedKinds.length > 0) {
        pushError(issues, 'carousel.cards', `Carrossel livre da Meta só aceita botão de resposta rápida ou de link (achado no card: ${unsupportedKinds.join(', ')}).`)
      } else if (lim.uniformButtonKind && kinds.size > 1) {
        pushError(issues, 'carousel.cards', 'Carrossel livre da Meta exige o MESMO tipo de botão em todos os cards (todos resposta rápida, ou todos link) — não é possível misturar.')
      }
      cards.forEach((card, i) => {
        const path = `carousel.cards[${i}]`
        checkMaxChars(issues, `${path}.body`, card.body, lim.cardBodyChars, 'Texto do card')
        if (!card.imageUrl && !card.videoUrl) {
          pushError(issues, `${path}.header`, 'Card precisa de imagem ou vídeo no cabeçalho.')
        }
        if (card.buttons.length === 0) {
          pushError(issues, `${path}.buttons`, 'Card de carrossel livre da Meta precisa de exatamente 1 botão.')
        } else if (card.buttons.length > lim.maxButtonsPerCard) {
          pushError(issues, `${path}.buttons`, `Máx. ${lim.maxButtonsPerCard} botão por card em carrossel livre da Meta (tem ${card.buttons.length}).`)
        }
      })
      break
    }

    case 'location': {
      const loc = msg.location
      if (!loc) { pushError(issues, 'location', 'Localização não configurada.'); break }
      if (!Number.isFinite(loc.latitude) || loc.latitude < -90 || loc.latitude > 90) {
        pushError(issues, 'location.latitude', 'Latitude precisa estar entre -90 e 90.')
      }
      if (!Number.isFinite(loc.longitude) || loc.longitude < -180 || loc.longitude > 180) {
        pushError(issues, 'location.longitude', 'Longitude precisa estar entre -180 e 180.')
      }
      break
    }

    case 'contact': {
      const contacts = msg.contact?.contacts ?? []
      if (contacts.length === 0) pushError(issues, 'contact.contacts', 'Adicione pelo menos 1 contato.')
      break
    }

    default:
      pushError(issues, 'kind', `Tipo desconhecido: "${msg.kind}".`)
  }

  return issues
}

// ─── Construção (espelho de meta-interactive-build.ts) ──────────────────────

export interface MetaCarouselCardMedia {
  format: 'image' | 'video'
  id?: string
  link?: string
}

export type MetaInteractiveBody = Record<string, unknown>

function textHeaderAndFooter(msg: InteractiveMessage): Record<string, unknown> {
  const extra: Record<string, unknown> = {}
  if (msg.title) extra.header = { type: 'text', text: msg.title }
  if (msg.footer) extra.footer = { text: msg.footer }
  return extra
}

export function buildMetaInteractiveMessage(
  msg: InteractiveMessage,
  bodyText: string,
  cardMedia: (MetaCarouselCardMedia | undefined)[] = [],
): MetaInteractiveBody {
  switch (msg.kind) {
    case 'reply': {
      const buttons = (msg.buttons ?? []).filter((b): b is ReplyButton => b.kind === 'reply')
      return {
        type: 'interactive',
        interactive: {
          type: 'button',
          ...textHeaderAndFooter(msg),
          body: { text: bodyText },
          action: { buttons: buttons.map(b => ({ type: 'reply', reply: { id: b.id, title: b.label } })) },
        },
      }
    }

    case 'list': {
      const list = msg.list
      return {
        type: 'interactive',
        interactive: {
          type: 'list',
          ...textHeaderAndFooter(msg),
          body: { text: bodyText },
          action: {
            button: list?.buttonText ?? '',
            sections: (list?.sections ?? []).map(s => ({
              title: s.title,
              rows: s.rows.map(r => ({ id: r.rowId, title: r.title, ...(r.description ? { description: r.description } : {}) })),
            })),
          },
        },
      }
    }

    case 'cta': {
      const button = (msg.buttons ?? []).find((b): b is UrlButton => b.kind === 'url')
      return {
        type: 'interactive',
        interactive: {
          type: 'cta_url',
          ...textHeaderAndFooter(msg),
          body: { text: bodyText },
          action: { name: 'cta_url', parameters: { display_text: button?.label ?? '', url: button?.url ?? '' } },
        },
      }
    }

    case 'carousel': {
      const cards = msg.carousel?.cards ?? []
      // uniformButtonKind (ver META_INTERACTIVE_LIMITS acima): todos os
      // cards usam o MESMO tipo de botão -- validateInteractiveForMeta já
      // garante isso antes de chegar aqui, então decidir pelo primeiro
      // card com botão é seguro.
      const firstButtonKind = cards.find(c => c.buttons.length > 0)?.buttons[0]?.kind
      return {
        type: 'interactive',
        interactive: {
          type: 'carousel',
          body: { text: bodyText },
          action: { cards: cards.map((card, i) => buildCarouselCard(card, i, firstButtonKind, cardMedia[i])) },
        },
      }
    }

    case 'location': {
      const loc = msg.location
      return {
        type: 'location',
        location: {
          latitude: loc?.latitude ?? 0,
          longitude: loc?.longitude ?? 0,
          ...(loc?.name ? { name: loc.name } : {}),
          ...(loc?.address ? { address: loc.address } : {}),
        },
      }
    }

    case 'contact': {
      // Formato oficial da Meta pra `contacts[]` -- NUNCA testado ao vivo
      // (fora do escopo dos spikes F1-F7 do Bloco 0). Antes de habilitar
      // este kind na UI (Bloco 6/8), recomenda-se 1 spike real de
      // confirmação, mesmo padrão já usado pros outros 6 tipos.
      const contacts = msg.contact?.contacts ?? []
      return {
        type: 'contacts',
        contacts: contacts.map(c => ({
          name: { formatted_name: c.fullName, first_name: c.fullName.split(' ')[0] || c.fullName },
          phones: [{ phone: c.phone }],
          ...(c.organization ? { org: { company: c.organization } } : {}),
          ...(c.email ? { emails: [{ email: c.email }] } : {}),
        })),
      }
    }

    default:
      throw new Error(`buildMetaInteractiveMessage: kind "${msg.kind}" não suportado pela Meta`)
  }
}

function buildCarouselCard(
  card: CarouselCard,
  index: number,
  buttonKind: 'reply' | 'url' | 'copy' | 'pix' | undefined,
  media: MetaCarouselCardMedia | undefined,
): Record<string, unknown> {
  const format = media?.format ?? (card.videoUrl && !card.imageUrl ? 'video' : 'image')
  const header = {
    type: format,
    [format]: media?.id ? { id: media.id } : { link: media?.link ?? (format === 'video' ? card.videoUrl : card.imageUrl) },
  }

  if (buttonKind === 'reply') {
    const button = card.buttons.find((b): b is ReplyButton => b.kind === 'reply')
    return {
      card_index: index,
      type: 'button',
      header,
      body: { text: card.body },
      action: { buttons: button ? [{ type: 'quick_reply', quick_reply: { id: button.id, title: button.label } }] : [] },
    }
  }
  const button = card.buttons.find((b): b is UrlButton => b.kind === 'url')
  return {
    card_index: index,
    type: 'cta_url',
    header,
    body: { text: card.body },
    action: { name: 'cta_url', parameters: { display_text: button?.label ?? '', url: button?.url ?? '' } },
  }
}
