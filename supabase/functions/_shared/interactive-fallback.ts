// Gera o texto equivalente de uma mensagem interativa — usado quando o envio
// interativo falha com um erro que PROVA não-entrega (4xx de validação de
// payload — ver _shared/whatsapp-deliver.ts, Fase 7) e quando o usuário
// alterna o preview pra "Se der erro".
//
// MANTER EM SINCRONIA com src/lib/interactive/fallback.ts — mesmo padrão de
// espelho de _shared/interactive-types.ts ↔ src/lib/interactive/types.ts.
// Os testes de cada lado usam a MESMA tabela de casos.
//
// Função PURA e determinística: sem Math.random, sem I/O, sem depender de
// hora do relógio. NÃO resolve variáveis ({nome} etc) nem spintax — quem faz
// isso é o sender (_shared/interactive-interpolate.ts), depois. Isso é
// verificado no teste: {nome} não resolvido deve aparecer literal na saída.

import type { InteractiveMessage } from './interactive-types.ts'

const NUMBER_EMOJI = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟']

function numberLabel(n: number): string {
  return n <= 10 ? NUMBER_EMOJI[n - 1] : `${n}.`
}

function joinNonEmpty(parts: (string | undefined | null)[], sep = '\n\n'): string {
  return parts.filter((p): p is string => !!p && p.trim().length > 0).join(sep)
}

/**
 * Constrói o texto equivalente de uma interativa. `body` é o texto externo ao
 * envelope (o que hoje vive em `body_text` da campanha/step) — nunca
 * interpolado aqui, só concatenado.
 */
export function buildFallbackText(body: string, msg: InteractiveMessage): string {
  if (msg.fallbackText) return msg.fallbackText

  const titleLine = msg.title ? `*${msg.title}*` : undefined
  const footerLine = msg.footer

  switch (msg.kind) {
    case 'reply': {
      const buttons = msg.buttons ?? []
      const optionLines = buttons
        .filter(b => b.kind === 'reply')
        .map((b, i) => `${numberLabel(i + 1)} ${b.label}`)
        .join('\n')
      return joinNonEmpty([
        titleLine, body, optionLines,
        buttons.length > 0 ? 'Responda com o número da opção.' : undefined,
        footerLine,
      ])
    }

    case 'cta': {
      const buttons = msg.buttons ?? []
      const lines = buttons.map(b => {
        if (b.kind === 'url') return `🔗 ${b.label}: ${b.url}`
        if (b.kind === 'copy') return `📋 ${b.label}: ${b.copyCode}`
        return `${b.label}`
      }).join('\n')
      return joinNonEmpty([titleLine, body, lines, footerLine])
    }

    case 'pix': {
      const pixButton = (msg.buttons ?? []).find(b => b.kind === 'pix')
      if (!pixButton || pixButton.kind !== 'pix') return joinNonEmpty([titleLine, body, footerLine])
      const lines = [
        `💠 Chave PIX (${pixButton.keyType}):`,
        pixButton.key,
        `Favorecido: ${pixButton.merchantName}`,
      ].join('\n')
      return joinNonEmpty([titleLine, body, lines, footerLine])
    }

    case 'list': {
      const list = msg.list
      if (!list) return joinNonEmpty([titleLine, body, footerLine])
      let counter = 0
      const sectionBlocks = list.sections.map(section => {
        const rowLines = section.rows.map(row => {
          counter += 1
          const desc = row.description ? ` — ${row.description}` : ''
          return `${numberLabel(counter)} ${row.title}${desc}`
        }).join('\n')
        return joinNonEmpty([`*${section.title}*`, rowLines], '\n')
      })
      const hasRows = counter > 0
      return joinNonEmpty([
        titleLine, body,
        sectionBlocks.join('\n\n'),
        hasRows ? 'Responda com o número da opção.' : undefined,
        footerLine,
      ])
    }

    case 'carousel': {
      const cards = msg.carousel?.cards ?? []
      const blocks = cards.map((card, i) => {
        const buttonLines = card.buttons.map(b => {
          if (b.kind === 'url') return `🔗 ${b.label}: ${b.url}`
          if (b.kind === 'copy') return `📋 ${b.label}: ${b.copyCode}`
          return `${b.label}`
        }).join('\n')
        // Não incluir card.imageUrl aqui: o fallback é texto puro (não
        // renderiza imagem), então um link cru de CDN não ajuda o lead e
        // parece spam. body/footer já descrevem o card.
        return joinNonEmpty([
          `*${i + 1}. ${card.body}*`,
          card.footer,
          buttonLines,
        ], '\n')
      })
      return joinNonEmpty([titleLine, body, blocks.join('\n\n')])
    }

    case 'poll': {
      const poll = msg.poll
      if (!poll) return joinNonEmpty([titleLine, body, footerLine])
      const optionLines = poll.options.map((o, i) => `${numberLabel(i + 1)} ${o.text}`).join('\n')
      return joinNonEmpty([
        body, `*${poll.question}*`, optionLines,
        poll.options.length > 0 ? 'Responda com o número da opção.' : undefined,
      ])
    }

    case 'location': {
      const loc = msg.location
      if (!loc) return joinNonEmpty([titleLine, body, footerLine])
      const mapsUrl = `https://maps.google.com/?q=${loc.latitude},${loc.longitude}`
      return joinNonEmpty([
        body,
        joinNonEmpty([loc.name ? `📍 ${loc.name}` : '📍', loc.address, mapsUrl], '\n'),
      ])
    }

    case 'contact': {
      const contacts = msg.contact?.contacts ?? []
      const blocks = contacts.map(c => joinNonEmpty([
        `👤 ${c.fullName}`,
        `📞 ${c.phone}`,
        c.organization,
      ], '\n'))
      return joinNonEmpty([titleLine, body, blocks.join('\n\n')])
    }

    default:
      return joinNonEmpty([titleLine, body, footerLine])
  }
}
