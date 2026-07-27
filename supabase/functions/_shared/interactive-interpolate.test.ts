import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { interpolateInteractive } from './interactive-interpolate.ts'
import type { InteractiveMessage } from './interactive-types.ts'
import type { MessageVarsLead } from './message-vars.ts'

const NOW = new Date('2026-07-27T14:05:00-03:00')
const LEAD: MessageVarsLead = { name: 'Maria', email: 'maria@x.com', phone: '5511999998888', city: 'SP', category: 'Padaria' }

Deno.test('interpolateInteractive - reply: title/footer/button.label interpolados, button.id intocado', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    title: 'Olá {nome}', footer: 'Rodapé {empresa}',
    buttons: [{ kind: 'reply', label: 'Confirmar, {nome}?', id: 'opt_{nome}_confirm' }],
  }
  const out = interpolateInteractive(msg, LEAD, false, NOW)
  assertEquals(out.title, 'Olá Maria')
  assertEquals(out.footer, 'Rodapé Padaria')
  assertEquals(out.buttons?.[0].label, 'Confirmar, Maria?')
  assertEquals((out.buttons?.[0] as { id: string }).id, 'opt_{nome}_confirm')
})

Deno.test('interpolateInteractive - list: title/footer/buttonText/section.title/row.title/description interpolados, rowId intocado', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'list',
    title: 'Oi {nome}', footer: 'De {empresa}',
    list: {
      buttonText: 'Ver opções, {nome}',
      sections: [{
        title: 'Seção {empresa}',
        rows: [{ title: 'Linha {nome}', description: 'Desc {cidade}', rowId: 'row_{nome}' }],
      }],
    },
  }
  const out = interpolateInteractive(msg, LEAD, false, NOW)
  assertEquals(out.title, 'Oi Maria')
  assertEquals(out.footer, 'De Padaria')
  assertEquals(out.list?.buttonText, 'Ver opções, Maria')
  assertEquals(out.list?.sections[0].title, 'Seção Padaria')
  assertEquals(out.list?.sections[0].rows[0].title, 'Linha Maria')
  assertEquals(out.list?.sections[0].rows[0].description, 'Desc SP')
  assertEquals(out.list?.sections[0].rows[0].rowId, 'row_{nome}')
})

Deno.test('interpolateInteractive - grupo: variáveis de lead ficam literais em title/button.label', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    title: 'Olá {nome}',
    buttons: [{ kind: 'reply', label: 'Confirmar {nome}', id: 'opt_confirm' }],
  }
  const out = interpolateInteractive(msg, LEAD, true, NOW)
  assertEquals(out.title, 'Olá {nome}')
  assertEquals(out.buttons?.[0].label, 'Confirmar {nome}')
})

Deno.test('interpolateInteractive - title/footer ausentes permanecem undefined (não viram string vazia)', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'reply', buttons: [{ kind: 'reply', label: 'A', id: 'a' }] }
  const out = interpolateInteractive(msg, LEAD, false, NOW)
  assertEquals(out.title, undefined)
  assertEquals(out.footer, undefined)
})

Deno.test('interpolateInteractive - row.description ausente permanece undefined', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'list',
    list: { buttonText: 'Ver', sections: [{ title: 'S', rows: [{ title: 'Linha', rowId: 'r1' }] }] },
  }
  const out = interpolateInteractive(msg, LEAD, false, NOW)
  assertEquals(out.list?.sections[0].rows[0].description, undefined)
})

Deno.test('interpolateInteractive - função é pura: mesma entrada sempre produz a mesma saída', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'reply', title: '{nome}', buttons: [{ kind: 'reply', label: 'A', id: 'a' }] }
  const r1 = interpolateInteractive(msg, LEAD, false, NOW)
  const r2 = interpolateInteractive(msg, LEAD, false, NOW)
  assertEquals(r1, r2)
})

Deno.test('interpolateInteractive - cta: label interpolado, URL recebe percent-encoding no VALOR substituído', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'cta',
    buttons: [
      { kind: 'url', label: 'Olá {nome}', url: 'https://x.com/ref?nome={nome}&fixo=abc' },
      { kind: 'copy', label: 'Copiar {nome}', copyCode: 'CODE_{nome}' },
    ],
  }
  const out = interpolateInteractive(msg, LEAD, false, NOW)
  assertEquals(out.buttons?.[0].label, 'Olá Maria')
  assertEquals((out.buttons?.[0] as { url: string }).url, 'https://x.com/ref?nome=Maria&fixo=abc')
  assertEquals(out.buttons?.[1].label, 'Copiar Maria')
  assertEquals((out.buttons?.[1] as { copyCode: string }).copyCode, 'CODE_{nome}') // copyCode NUNCA interpolado
})

Deno.test('interpolateInteractive - cta: valor com caractere especial vira percent-encoded na URL', () => {
  const lead: MessageVarsLead = { ...LEAD, name: 'João & Maria' }
  const msg: InteractiveMessage = { v: 1, kind: 'cta', buttons: [{ kind: 'url', label: 'X', url: 'https://x.com/?nome={nome}' }] }
  const out = interpolateInteractive(msg, lead, false, NOW)
  assertEquals((out.buttons?.[0] as { url: string }).url, 'https://x.com/?nome=Jo%C3%A3o%20%26%20Maria')
})

Deno.test('interpolateInteractive - pix: label interpolado, demais campos PIX intocados (dado financeiro)', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'pix',
    buttons: [{ kind: 'pix', label: 'Pagar, {nome}', currency: 'BRL', merchantName: 'Loja {empresa}', keyType: 'random', key: 'abc-{nome}' }],
  }
  const out = interpolateInteractive(msg, LEAD, false, NOW)
  const btn = out.buttons?.[0] as { label: string; merchantName: string; key: string }
  assertEquals(btn.label, 'Pagar, Maria')
  assertEquals(btn.merchantName, 'Loja {empresa}')
  assertEquals(btn.key, 'abc-{nome}')
})

Deno.test('interpolateInteractive - carousel: body/footer/button.label interpolados, imageUrl intocado', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [{
      body: 'Oi {nome}', footer: 'De {empresa}', imageUrl: 'https://cdn/{nome}.png',
      buttons: [{ kind: 'reply', label: 'Quero, {nome}', id: 'opt_1' }],
    }] },
  }
  const out = interpolateInteractive(msg, LEAD, false, NOW)
  const card = out.carousel!.cards[0]
  assertEquals(card.body, 'Oi Maria')
  assertEquals(card.footer, 'De Padaria')
  assertEquals(card.imageUrl, 'https://cdn/{nome}.png')
  assertEquals(card.buttons[0].label, 'Quero, Maria')
})

Deno.test('interpolateInteractive - poll: question e option.text interpolados, option.id intocado', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'poll',
    poll: { question: 'Oi {nome}, prefere?', options: [{ id: 'opt_{nome}', text: 'Opção de {empresa}' }], selectableCount: 1 },
  }
  const out = interpolateInteractive(msg, LEAD, false, NOW)
  assertEquals(out.poll?.question, 'Oi Maria, prefere?')
  assertEquals(out.poll?.options[0].text, 'Opção de Padaria')
  assertEquals(out.poll?.options[0].id, 'opt_{nome}')
})

Deno.test('interpolateInteractive - location: name/address interpolados, coordenadas nunca', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'location',
    location: { latitude: -8.05, longitude: -34.9, name: 'Loja de {nome}', address: 'Rua {cidade}' },
  }
  const out = interpolateInteractive(msg, LEAD, false, NOW)
  assertEquals(out.location?.name, 'Loja de Maria')
  assertEquals(out.location?.address, 'Rua SP')
  assertEquals(out.location?.latitude, -8.05)
  assertEquals(out.location?.longitude, -34.9)
})

Deno.test('interpolateInteractive - contact: fullName/organization interpolados, phone/email nunca', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'contact',
    contact: { contacts: [{ fullName: 'Vendedor de {nome}', phone: '{telefone}', organization: 'Loja {empresa}', email: '{email}' }] },
  }
  const out = interpolateInteractive(msg, LEAD, false, NOW)
  const c = out.contact!.contacts[0]
  assertEquals(c.fullName, 'Vendedor de Maria')
  assertEquals(c.organization, 'Loja Padaria')
  assertEquals(c.phone, '{telefone}')
  assertEquals(c.email, '{email}')
})
