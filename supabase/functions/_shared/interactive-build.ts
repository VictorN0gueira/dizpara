// Traduz o InteractiveMessage canônico (já interpolado — ver
// interactive-interpolate.ts) pro payload real da Evolution API 2.4.0-rc2.
// Fase 7 do plano de "Mensagens Interativas do WhatsApp" — reply/list usam
// shapes confirmados no probe real (Fase 0,
// docs/superpowers/specs/2026-07-26-evolution-2.4.0-rc2-probe-findings.md).
//
// Fase 13 (cta/pix/carousel/location/contact): shapes vêm da tabela "Modelo
// canônico" do plano (documentação/painel da Evolution), SEM captura de
// probe real — mesmo risco que o probe da Fase 0 existiu pra eliminar em
// reply/list (o probe já corrigiu uma suposição errada do próprio plano no
// payload de envio do Poll: `values`, não `options`). Por isso estes 5 kinds
// ficam com `availability: 'ga'` na UI só depois desta ressalva registrada no
// plano — recomendação: rodar um probe dedicado contra um chip de teste
// antes de expor em alto volume. `poll` é a exceção: seu payload de ENVIO
// foi confirmado no probe (Fase 0); só o voto (leitura) ficou fora de
// escopo, decisão já tomada ("envia, não lê").
//
// `path` não inclui a instância — o chamador (whatsapp-deliver.ts) embute,
// do mesmo jeito que os outros call-sites de evoFetch já fazem.

import type { InteractiveMessage, ReplyButton, UrlButton, CopyButton, PixButton } from './interactive-types.ts'

export interface EvoSendRequest {
  path: string
  payload: Record<string, unknown>
}

/**
 * `bodyText` é o corpo externo ao envelope (hoje vive em `body_text` da
 * campanha/step, já interpolado e com spintax resolvido pelo chamador) —
 * vira `description` no payload da Evolution, tanto pra Reply quanto pra
 * List (achado do probe: os dois usam `description`, não `body`).
 */
export function buildInteractivePayload(
  msg: InteractiveMessage,
  phone: string,
  bodyText: string,
  delayMs: number,
): EvoSendRequest {
  if (msg.kind === 'reply') {
    const buttons = (msg.buttons ?? []).filter((b): b is ReplyButton => b.kind === 'reply')
    return {
      path: '/message/sendButtons',
      payload: {
        number: phone,
        title: msg.title,
        description: bodyText,
        footer: msg.footer,
        buttons: buttons.map(b => ({ type: 'reply', displayText: b.label, id: b.id })),
        delay: delayMs,
      },
    }
  }

  if (msg.kind === 'list') {
    const list = msg.list
    return {
      path: '/message/sendList',
      payload: {
        number: phone,
        // BUG REAL confirmado em produção (2026-07-27): a Evolution rejeita
        // sendList com 400 "instance requires property title"/"footerText"
        // quando a chave não existe no payload — diferente de sendButtons
        // (reply/cta/pix), que tolera título/rodapé ausentes. Como title/
        // footer são opcionais no modelo canônico, `JSON.stringify` omite a
        // chave quando `undefined` — por isso o `?? ''` aqui: garante que a
        // propriedade sempre EXISTE (vazia, se não preenchida), sem mudar a
        // validação de edição (que continua sem exigir esses campos).
        title: msg.title ?? '',
        description: bodyText,
        // achado do probe: List usa `footerText`, não `footer` (Reply usa `footer`) —
        // a mesma armadilha documentada no plano ("footer vs footerText").
        footerText: msg.footer ?? '',
        buttonText: list?.buttonText,
        sections: (list?.sections ?? []).map(s => ({
          title: s.title,
          rows: s.rows.map(r => ({ title: r.title, description: r.description, rowId: r.rowId })),
        })),
        delay: delayMs,
      },
    }
  }

  if (msg.kind === 'cta') {
    const buttons = (msg.buttons ?? []).filter((b): b is UrlButton | CopyButton => b.kind === 'url' || b.kind === 'copy')
    return {
      path: '/message/sendButtons',
      payload: {
        number: phone,
        title: msg.title,
        description: bodyText,
        footer: msg.footer,
        buttons: buttons.map(b => b.kind === 'url'
          ? { type: 'url', displayText: b.label, url: b.url }
          : { type: 'copy', displayText: b.label, copyCode: b.copyCode }),
        delay: delayMs,
      },
    }
  }

  if (msg.kind === 'pix') {
    const pixButton = (msg.buttons ?? []).find((b): b is PixButton => b.kind === 'pix')
    return {
      path: '/message/sendButtons',
      payload: {
        number: phone,
        title: msg.title,
        description: bodyText,
        footer: msg.footer,
        buttons: pixButton ? [{
          type: 'pix',
          currency: pixButton.currency,
          name: pixButton.merchantName,
          keyType: pixButton.keyType,
          key: pixButton.key,
        }] : [],
        delay: delayMs,
      },
    }
  }

  if (msg.kind === 'carousel') {
    const cards = msg.carousel?.cards ?? []
    return {
      path: '/message/sendCarousel',
      payload: {
        number: phone,
        // BUG REAL confirmado em produção (2026-07-27): a Evolution rejeita
        // sendCarousel com 400 "instance requires property \"body\"" — o
        // modelo canônico do plano já indicava esse campo na raiz (distinto
        // do `description` usado por reply/list), mas a implementação
        // original só escrevia `body` por card, nunca na raiz do payload.
        body: bodyText,
        cards: cards.map(card => ({
          body: card.body,
          // Mesma defesa do bug real de sendList (comentário acima) —
          // `footer` opcional garantido presente, mesmo vazio.
          footer: card.footer ?? '',
          imageUrl: card.imageUrl,
          buttons: card.buttons.map(b => {
            if (b.kind === 'url') return { type: 'url', displayText: b.label, url: b.url }
            if (b.kind === 'copy') return { type: 'copy', displayText: b.label, copyCode: b.copyCode }
            return { type: 'reply', displayText: b.label, id: b.id }
          }),
        })),
        delay: delayMs,
      },
    }
  }

  if (msg.kind === 'poll') {
    const poll = msg.poll
    return {
      path: '/message/sendPoll',
      payload: {
        number: phone,
        // achado do probe (Fase 0): a Evolution espera `name`+`values`, não
        // `question`+`options` como o modelo canônico interno usa.
        name: poll?.question ?? '',
        selectableCount: poll?.selectableCount ?? 1,
        values: (poll?.options ?? []).map(o => o.text),
      },
    }
  }

  if (msg.kind === 'location') {
    const loc = msg.location
    return {
      path: '/message/sendLocation',
      payload: {
        number: phone,
        latitude: loc?.latitude ?? 0,
        longitude: loc?.longitude ?? 0,
        // Mesma defesa do bug real de sendList (comentário acima) — name/
        // address opcionais garantidos presentes, mesmo vazios.
        name: loc?.name ?? '',
        address: loc?.address ?? '',
      },
    }
  }

  if (msg.kind === 'contact') {
    const contacts = msg.contact?.contacts ?? []
    return {
      path: '/message/sendContact',
      payload: {
        number: phone,
        contact: contacts.map(c => ({
          fullName: c.fullName,
          phoneNumber: c.phone,
          // Mesma defesa do bug real de sendList (comentário acima) —
          // organization/email opcionais garantidos presentes, mesmo vazios.
          organization: c.organization ?? '',
          email: c.email ?? '',
        })),
      },
    }
  }

  throw new Error(`buildInteractivePayload: kind "${msg.kind}" desconhecido`)
}
