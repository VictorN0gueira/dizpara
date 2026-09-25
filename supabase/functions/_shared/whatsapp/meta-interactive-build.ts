// supabase/functions/_shared/whatsapp/meta-interactive-build.ts
//
// Traduz o InteractiveMessage canônico (mesmo modelo usado pela Evolution,
// ../interactive-types.ts) pro payload de mensagem LIVRE (fora de janela
// de template) da Meta Cloud API. Formatos de reply/list/cta_url/carousel
// confirmados ao vivo no Bloco 0 (F1-F5,
// docs/superpowers/specs/2026-09-23-meta-fase3-spikes.md) -- location/
// contact seguem só a documentação oficial da Meta, NUNCA testados ao
// vivo (fora do escopo dos spikes F1-F7 -- ver nota no case abaixo).
//
// Diferente de buildInteractivePayload (Evolution, interactive-build.ts),
// que devolve {path, payload} porque a Evolution tem endpoints distintos
// por tipo de mensagem, a Meta usa sempre o MESMO endpoint
// (POST /{phone_number_id}/messages) -- esta função devolve só o CORPO da
// mensagem (sem messaging_product/to/recipient_type, que o chamador --
// sendViaMetaOfficial em provider.ts -- já adiciona).

import type { InteractiveMessage, ReplyButton, UrlButton, CarouselCard } from '../interactive-types.ts'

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
      // uniformButtonKind (ver meta-interactive-limits.ts): todos os cards
      // usam o MESMO tipo de botão -- validateInteractiveForMeta já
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
