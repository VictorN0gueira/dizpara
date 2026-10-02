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

import { INTERACTIVE_LIMITS, type InteractiveMessage, type ReplyButton, type UrlButton, type CopyButton, type PixButton } from './interactive-types.ts'

export interface EvoSendRequest {
  path: string
  payload: Record<string, unknown>
}

// Fase 24.1/24.2 (Ultimate Code Review — CRÍTICO): validateInteractive() só
// roda na EDIÇÃO, sobre o template cru — o próprio comentário do arquivo já
// dizia que a passada de ENVIO (pós-interpolação) era responsabilidade
// daqui, mas nunca foi implementada. Um botão com label "{nome}" passa na
// edição (6 chars) e vira 33 chars pra "Maria Eduarda dos Santos Oliveira"
// depois de interpolado — a Evolution rejeita com 4xx e a mensagem inteira
// degrada pra texto só pra esse lead, silenciosamente. Trunca (não rejeita)
// por code points — preserva emoji/par substituto intacto — pra a interativa
// continuar chegando, só com o campo cortado, em vez de perder a
// interatividade inteira por causa de um único campo longo.
function clamp(value: string | undefined, max: number): string | undefined {
  if (value === undefined) return value
  const chars = [...value]
  if (chars.length <= max) return value
  return chars.slice(0, Math.max(0, max - 1)).join('') + '…'
}

function clampRequired(value: string, max: number): string {
  return clamp(value, max) ?? value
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
        // Achado real do dono (2026-10-02, captura de WhatsApp real): título
        // ausente em sendButtons NÃO é tolerado de forma limpa -- em vez de a
        // chave sumir do payload (JSON.stringify omitiria `undefined`), a
        // mensagem chegava com a palavra literal "undefined" em negrito onde
        // o título iria. Mesma proteção que sendList já tinha desde o bug de
        // 2026-07-27 (ver comentário abaixo) -- a suposição de que
        // reply/cta/pix "toleravam" ausência estava errada, nunca tinha sido
        // confirmada ao vivo.
        title: clamp(msg.title, INTERACTIVE_LIMITS.titleChars) ?? '',
        description: clampRequired(bodyText, INTERACTIVE_LIMITS.bodyChars),
        footer: clamp(msg.footer, INTERACTIVE_LIMITS.footerChars) ?? '',
        buttons: buttons.map(b => ({ type: 'reply', displayText: clampRequired(b.label, INTERACTIVE_LIMITS.reply.labelChars), id: b.id })),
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
        // quando a chave não existe no payload. Como title/footer são
        // opcionais no modelo canônico, `JSON.stringify` omite a chave quando
        // `undefined` — por isso o `?? ''` aqui: garante que a propriedade
        // sempre EXISTE (vazia, se não preenchida), sem mudar a validação de
        // edição (que continua sem exigir esses campos). Achado 2026-10-02:
        // sendButtons (reply/cta/pix) tem o MESMO problema, só que de forma
        // diferente -- em vez de rejeitar com 400, a Evolution/WhatsApp
        // renderiza a string literal "undefined" na mensagem recebida (ver
        // comentário em 'reply' acima). Os 4 kinds agora usam `?? ''`.
        title: clamp(msg.title, INTERACTIVE_LIMITS.titleChars) ?? '',
        description: clampRequired(bodyText, INTERACTIVE_LIMITS.bodyChars),
        // achado do probe: List usa `footerText`, não `footer` (Reply usa `footer`) —
        // a mesma armadilha documentada no plano ("footer vs footerText").
        footerText: clamp(msg.footer, INTERACTIVE_LIMITS.footerChars) ?? '',
        buttonText: clamp(list?.buttonText, INTERACTIVE_LIMITS.list.buttonTextChars),
        sections: (list?.sections ?? []).map(s => ({
          title: s.title,
          rows: s.rows.map(r => ({
            title: clampRequired(r.title, INTERACTIVE_LIMITS.list.rowTitleChars),
            description: clamp(r.description, INTERACTIVE_LIMITS.list.rowDescriptionChars),
            rowId: r.rowId,
          })),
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
        // Mesmo achado do kind 'reply' acima -- título/rodapé ausentes
        // viravam a string literal "undefined" na mensagem recebida.
        title: clamp(msg.title, INTERACTIVE_LIMITS.titleChars) ?? '',
        description: clampRequired(bodyText, INTERACTIVE_LIMITS.bodyChars),
        footer: clamp(msg.footer, INTERACTIVE_LIMITS.footerChars) ?? '',
        buttons: buttons.map(b => b.kind === 'url'
          ? { type: 'url', displayText: clampRequired(b.label, INTERACTIVE_LIMITS.cta.labelChars), url: b.url }
          : { type: 'copy', displayText: clampRequired(b.label, INTERACTIVE_LIMITS.cta.labelChars), copyCode: b.copyCode }),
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
        // Mesmo achado do kind 'reply' acima -- título/rodapé ausentes
        // viravam a string literal "undefined" na mensagem recebida.
        title: clamp(msg.title, INTERACTIVE_LIMITS.titleChars) ?? '',
        description: clampRequired(bodyText, INTERACTIVE_LIMITS.bodyChars),
        footer: clamp(msg.footer, INTERACTIVE_LIMITS.footerChars) ?? '',
        buttons: pixButton ? [{
          type: 'pix',
          currency: pixButton.currency,
          name: clampRequired(pixButton.merchantName, INTERACTIVE_LIMITS.pix.merchantNameChars),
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
        body: clampRequired(bodyText, INTERACTIVE_LIMITS.carousel.cardBodyChars),
        cards: cards.map(card => ({
          body: clampRequired(card.body, INTERACTIVE_LIMITS.carousel.cardBodyChars),
          // Mesma defesa do bug real de sendList (comentário acima) —
          // `footer` opcional garantido presente, mesmo vazio.
          footer: clamp(card.footer, INTERACTIVE_LIMITS.carousel.cardFooterChars) ?? '',
          imageUrl: card.imageUrl,
          // validateButtonsCommon (interactive-validate.ts) valida botões de
          // card de carrossel com o mesmo limite de reply.labelChars — clamp
          // espelha a mesma régua pós-interpolação.
          buttons: card.buttons.map(b => {
            const label = clampRequired(b.label, INTERACTIVE_LIMITS.reply.labelChars)
            if (b.kind === 'url') return { type: 'url', displayText: label, url: b.url }
            if (b.kind === 'copy') return { type: 'copy', displayText: label, copyCode: b.copyCode }
            return { type: 'reply', displayText: label, id: b.id }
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
        name: clamp(poll?.question, INTERACTIVE_LIMITS.poll.questionChars) ?? '',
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
