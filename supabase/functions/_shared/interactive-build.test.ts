import { assertEquals, assertThrows } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { buildInteractivePayload } from './interactive-build.ts'
import type { InteractiveMessage } from './interactive-types.ts'

Deno.test('buildInteractivePayload - reply monta sendButtons com footer (não footerText)', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply', title: 'Título', footer: 'Rodapé',
    buttons: [
      { kind: 'reply', label: 'Confirmar', id: 'opt_confirm' },
      { kind: 'reply', label: 'Cancelar', id: 'opt_cancel' },
    ],
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'Corpo da mensagem', 3000)
  assertEquals(req.path, '/message/sendButtons')
  assertEquals(req.payload, {
    number: '5511999998888',
    title: 'Título',
    description: 'Corpo da mensagem',
    footer: 'Rodapé',
    buttons: [
      { type: 'reply', displayText: 'Confirmar', id: 'opt_confirm' },
      { type: 'reply', displayText: 'Cancelar', id: 'opt_cancel' },
    ],
    delay: 3000,
  })
})

Deno.test('buildInteractivePayload - list monta sendList com footerText (não footer)', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'list', title: 'Título', footer: 'Rodapé',
    list: {
      buttonText: 'Ver opções',
      sections: [{ title: 'Opções', rows: [
        { title: 'Opção A', description: 'Primeira', rowId: 'row_a' },
        { title: 'Opção B', rowId: 'row_b' },
      ] }],
    },
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'Escolha uma opção', 0)
  assertEquals(req.path, '/message/sendList')
  assertEquals(req.payload, {
    number: '5511999998888',
    title: 'Título',
    description: 'Escolha uma opção',
    footerText: 'Rodapé',
    buttonText: 'Ver opções',
    sections: [{ title: 'Opções', rows: [
      { title: 'Opção A', description: 'Primeira', rowId: 'row_a' },
      { title: 'Opção B', description: undefined, rowId: 'row_b' },
    ] }],
    delay: 0,
  })
})

Deno.test('buildInteractivePayload - kind desconhecido lança erro explícito', () => {
  const msg = { v: 1, kind: 'unknown_future_kind' } as unknown as InteractiveMessage
  assertThrows(() => buildInteractivePayload(msg, '5511999998888', 'corpo', 0), Error, 'desconhecido')
})

Deno.test('buildInteractivePayload - cta monta sendButtons com botões url/copy', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'cta', title: 'Título', footer: 'Rodapé',
    buttons: [
      { kind: 'url', label: 'Abrir site', url: 'https://exemplo.com' },
      { kind: 'copy', label: 'Copiar cupom', copyCode: 'PROMO10' },
    ],
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'Corpo', 0)
  assertEquals(req.path, '/message/sendButtons')
  assertEquals(req.payload.buttons, [
    { type: 'url', displayText: 'Abrir site', url: 'https://exemplo.com' },
    { type: 'copy', displayText: 'Copiar cupom', copyCode: 'PROMO10' },
  ])
})

Deno.test('buildInteractivePayload - pix mapeia merchantName pro campo "name" do wire', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'pix',
    buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'Loja X', keyType: 'random', key: 'abc-123' }],
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'Corpo', 0)
  assertEquals(req.path, '/message/sendButtons')
  assertEquals(req.payload.buttons, [
    { type: 'pix', currency: 'BRL', name: 'Loja X', keyType: 'random', key: 'abc-123' },
  ])
})

Deno.test('buildInteractivePayload - carousel monta sendCarousel sem title/footer na raiz', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card A', footer: 'Rodapé A', imageUrl: 'https://img/a.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://x.com' }] },
      { body: 'Card B', imageUrl: 'https://img/b.png', buttons: [{ kind: 'reply', label: 'Quero', id: 'opt_b' }] },
    ] },
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'Corpo', 0)
  assertEquals(req.path, '/message/sendCarousel')
  assertEquals(req.payload.cards, [
    { body: 'Card A', footer: 'Rodapé A', imageUrl: 'https://img/a.png', buttons: [{ type: 'url', displayText: 'Ver', url: 'https://x.com' }] },
    { body: 'Card B', footer: undefined, imageUrl: 'https://img/b.png', buttons: [{ type: 'reply', displayText: 'Quero', id: 'opt_b' }] },
  ])
})

Deno.test('buildInteractivePayload - poll usa values (não options) no wire, achado do probe', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'poll',
    poll: { question: 'Qual sua preferência?', options: [{ id: '1', text: 'A' }, { id: '2', text: 'B' }], selectableCount: 1 },
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  assertEquals(req.path, '/message/sendPoll')
  assertEquals(req.payload, {
    number: '5511999998888',
    name: 'Qual sua preferência?',
    selectableCount: 1,
    values: ['A', 'B'],
  })
})

Deno.test('buildInteractivePayload - location monta sendLocation', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'location',
    location: { latitude: -8.05, longitude: -34.9, name: 'Loja Centro', address: 'Rua X, 123' },
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  assertEquals(req.path, '/message/sendLocation')
  assertEquals(req.payload, {
    number: '5511999998888',
    latitude: -8.05,
    longitude: -34.9,
    name: 'Loja Centro',
    address: 'Rua X, 123',
  })
})

Deno.test('buildInteractivePayload - contact monta sendContact', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'contact',
    contact: { contacts: [{ fullName: 'Maria Silva', phone: '5511988887777', organization: 'Clínica Y' }] },
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  assertEquals(req.path, '/message/sendContact')
  assertEquals(req.payload.contact, [
    { fullName: 'Maria Silva', phoneNumber: '5511988887777', organization: 'Clínica Y', email: undefined },
  ])
})

Deno.test('buildInteractivePayload - reply só considera botões kind=reply (defensivo contra payload misto)', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    // deno-lint-ignore no-explicit-any
    buttons: [{ kind: 'reply', label: 'A', id: 'a' }, { kind: 'url', label: 'B', url: 'https://x.com' } as any],
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  assertEquals((req.payload.buttons as unknown[]).length, 1)
})
