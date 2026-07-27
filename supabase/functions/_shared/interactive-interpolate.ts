// Passada de ENVIO (pós-edição) da interpolação de variáveis numa interativa
// — Fase 7 do plano de "Mensagens Interativas do WhatsApp". Reusa a MESMA
// substituição de {nome}/{email}/{telefone}/{cidade}/{empresa}/{data}/{hora}
// de message-vars.ts (interpolateVars), sem o truncamento de 3800 chars que
// é específico de corpo de mensagem de texto — os limites de campo de
// interativa (60 chars de título, 20 de rótulo de botão etc.) são impostos
// por quem monta o payload final (interactive-build.ts), não aqui.
//
// Nunca interpola (chave de máquina ou dado estruturado, não template):
// `button.id` / `row.rowId` / `pix.*` (moeda, favorecido, tipo de chave,
// chave) / coordenadas de `location` / `phone`+`email` de `contact`.
//
// URL de botão CTA é o único campo onde o VALOR substituído passa por
// `encodeURIComponent` (nunca a URL inteira) — ver `interpolateUrlValue`.

import { interpolateVars, type MessageVarsLead } from './message-vars.ts'
import type { InteractiveMessage, ReplyButton, UrlButton, CopyButton, PixButton } from './interactive-types.ts'

function f(raw: string | undefined, lead: MessageVarsLead | null, isGroup: boolean, now: Date): string | undefined {
  return raw === undefined ? undefined : interpolateVars(raw, lead, isGroup, now)
}

function interpolateUrlValue(raw: string, lead: MessageVarsLead | null, isGroup: boolean, now: Date): string {
  const dataStr = now.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
  const horaStr = now.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })
  const enc = (s: string | null | undefined) => encodeURIComponent(s ?? '')
  return isGroup
    ? raw.replace(/\{data\}/g, enc(dataStr)).replace(/\{hora\}/g, enc(horaStr))
    : raw
        .replace(/\{nome\}/g, enc(lead?.name))
        .replace(/\{email\}/g, enc(lead?.email))
        .replace(/\{telefone\}/g, enc(lead?.phone))
        .replace(/\{cidade\}/g, enc(lead?.city))
        .replace(/\{empresa\}/g, enc(lead?.category))
        .replace(/\{data\}/g, enc(dataStr))
        .replace(/\{hora\}/g, enc(horaStr))
}

/** Botões usados em reply/cta/pix/carousel-por-card — cada kind interpola o que faz sentido pra si. */
function interpolateButton(
  b: ReplyButton | UrlButton | CopyButton | PixButton,
  lead: MessageVarsLead | null,
  isGroup: boolean,
  now: Date,
): ReplyButton | UrlButton | CopyButton | PixButton {
  const label = interpolateVars(b.label, lead, isGroup, now)
  if (b.kind === 'url') return { ...b, label, url: interpolateUrlValue(b.url, lead, isGroup, now) }
  if (b.kind === 'copy') return { ...b, label } // copyCode NUNCA interpolado — é um código, não um template
  if (b.kind === 'pix') return { ...b, label } // demais campos PIX NUNCA interpolados (dado financeiro)
  return { ...b, label } // reply — id NUNCA interpolado
}

export function interpolateInteractive(
  msg: InteractiveMessage,
  lead: MessageVarsLead | null,
  isGroup: boolean,
  now: Date = new Date(),
): InteractiveMessage {
  const out: InteractiveMessage = {
    ...msg,
    title: f(msg.title, lead, isGroup, now),
    footer: f(msg.footer, lead, isGroup, now),
  }

  if ((msg.kind === 'reply' || msg.kind === 'cta' || msg.kind === 'pix') && msg.buttons) {
    out.buttons = msg.buttons.map(b => interpolateButton(b, lead, isGroup, now))
  }

  if (msg.kind === 'list' && msg.list) {
    out.list = {
      buttonText: interpolateVars(msg.list.buttonText, lead, isGroup, now),
      sections: msg.list.sections.map(s => ({
        title: interpolateVars(s.title, lead, isGroup, now),
        rows: s.rows.map(r => ({
          title: interpolateVars(r.title, lead, isGroup, now),
          description: f(r.description, lead, isGroup, now),
          rowId: r.rowId, // NUNCA interpolado
        })),
      })),
    }
  }

  if (msg.kind === 'carousel' && msg.carousel) {
    out.carousel = {
      cards: msg.carousel.cards.map(card => ({
        ...card,
        body: interpolateVars(card.body, lead, isGroup, now),
        footer: f(card.footer, lead, isGroup, now),
        // imageUrl NUNCA interpolado — é validado como URL pública antes do
        // envio (SSRF, ver interactive-validate.ts); interpolar abriria a
        // porta pra um {nome} malicioso virar destino de fetch.
        buttons: card.buttons.map(b => interpolateButton(b, lead, isGroup, now) as UrlButton | CopyButton | ReplyButton),
      })),
    }
  }

  if (msg.kind === 'poll' && msg.poll) {
    out.poll = {
      ...msg.poll,
      question: interpolateVars(msg.poll.question, lead, isGroup, now),
      options: msg.poll.options.map(o => ({ ...o, text: interpolateVars(o.text, lead, isGroup, now) })), // id NUNCA interpolado
    }
  }

  if (msg.kind === 'location' && msg.location) {
    out.location = {
      ...msg.location,
      // latitude/longitude NUNCA interpoladas — coordenadas, não texto.
      name: f(msg.location.name, lead, isGroup, now),
      address: f(msg.location.address, lead, isGroup, now),
    }
  }

  if (msg.kind === 'contact' && msg.contact) {
    out.contact = {
      contacts: msg.contact.contacts.map(c => ({
        ...c,
        fullName: interpolateVars(c.fullName, lead, isGroup, now),
        organization: f(c.organization, lead, isGroup, now),
        // phone/email NUNCA interpolados — são dados estruturados do cartão de contato, não texto livre.
      })),
    }
  }

  return out
}
