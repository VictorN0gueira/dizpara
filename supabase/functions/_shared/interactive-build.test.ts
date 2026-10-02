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
  assertEquals(req.payload.body, 'Corpo')
  assertEquals(req.payload.cards, [
    { body: 'Card A', footer: 'Rodapé A', imageUrl: 'https://img/a.png', buttons: [{ type: 'url', displayText: 'Ver', url: 'https://x.com' }] },
    { body: 'Card B', footer: '', imageUrl: 'https://img/b.png', buttons: [{ type: 'reply', displayText: 'Quero', id: 'opt_b' }] },
  ])
})

// Regressão do bug real de 2026-07-27: a Evolution rejeita sendCarousel com
// 400 "instance requires property \"body\"" na RAIZ do payload — distinto do
// `body` por card (que já existia). O modelo canônico do plano já apontava
// esse campo separado; a implementação original nunca o escreveu.
Deno.test('buildInteractivePayload - carousel inclui "body" na raiz do payload (distinto do body por card)', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [{ body: 'Card A', imageUrl: 'https://img/a.png', buttons: [{ kind: 'reply', label: 'Quero', id: 'opt_a' }] }] },
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'Confira nossas opções', 0)
  assertEquals(req.payload.body, 'Confira nossas opções')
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

Deno.test('buildInteractivePayload - location sem name/address: propriedades existem vazias', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'location',
    location: { latitude: -8.05, longitude: -34.9 },
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  assertEquals(req.payload.name, '')
  assertEquals(req.payload.address, '')
})

Deno.test('buildInteractivePayload - contact monta sendContact', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'contact',
    contact: { contacts: [{ fullName: 'Maria Silva', phone: '5511988887777', organization: 'Clínica Y' }] },
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  assertEquals(req.path, '/message/sendContact')
  assertEquals(req.payload.contact, [
    { fullName: 'Maria Silva', phoneNumber: '5511988887777', organization: 'Clínica Y', email: '' },
  ])
})

// Regressão do bug real de 2026-07-27: a Evolution rejeita sendList com 400
// "instance requires property title"/"footerText" quando a chave não existe
// no payload (sendButtons tolera ausência, sendList não). Sem o `?? ''`,
// title/footerText ficam `undefined` e o JSON.stringify final omite a chave.
Deno.test('buildInteractivePayload - list sem title/footer: propriedades existem vazias, não omitidas', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'list',
    list: { buttonText: 'Ver', sections: [{ title: 'Opções', rows: [{ title: 'A', rowId: 'row_a' }] }] },
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  assertEquals(req.payload.title, '')
  assertEquals(req.payload.footerText, '')
})

// Achado real do dono (2026-10-02, captura de WhatsApp real em produção):
// reply/cta/pix sem title/footer NÃO eram tolerados de forma limpa como o
// comentário antigo afirmava -- a mensagem chegava com a string literal
// "undefined" em negrito no lugar do título. Mesma proteção `?? ''` do
// kind 'list' (bug de 2026-07-27), agora espelhada nos 3 kinds que faltavam.
Deno.test('buildInteractivePayload - reply sem title/footer: propriedades existem vazias, nunca a string "undefined"', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [{ kind: 'reply', label: 'Confirmar', id: 'opt_confirm' }],
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  assertEquals(req.payload.title, '')
  assertEquals(req.payload.footer, '')
})

Deno.test('buildInteractivePayload - cta sem title/footer: propriedades existem vazias, nunca a string "undefined"', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'cta',
    buttons: [{ kind: 'url', label: 'Abrir site', url: 'https://exemplo.com' }],
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  assertEquals(req.payload.title, '')
  assertEquals(req.payload.footer, '')
})

Deno.test('buildInteractivePayload - pix sem title/footer: propriedades existem vazias, nunca a string "undefined"', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'pix',
    buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'Loja X', keyType: 'random', key: 'abc-123' }],
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  assertEquals(req.payload.title, '')
  assertEquals(req.payload.footer, '')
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

// Fase 24.2 (Ultimate Code Review — CRÍTICO): label com {nome} passa na
// edição (poucos chars) e vira grande demais depois de interpolado — sem
// clamp, a Evolution rejeita com 4xx e a interativa inteira degrada pra
// texto só pra esse lead, silenciosamente. buildInteractivePayload recebe o
// msg JÁ interpolado (ver interactive-interpolate.ts) — o clamp é a última
// linha de defesa antes do payload sair pra Evolution.

Deno.test('buildInteractivePayload - reply trunca label pós-interpolação além de 20 chars', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [{ kind: 'reply', label: 'Maria Eduarda dos Santos Oliveira', id: 'opt_a' }],
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  const label = (req.payload.buttons as Array<{ displayText: string }>)[0].displayText
  assertEquals([...label].length <= 20, true)
  assertEquals(label.endsWith('…'), true)
})

Deno.test('buildInteractivePayload - reply preserva label dentro do limite sem alterar', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [{ kind: 'reply', label: 'Confirmar', id: 'opt_a' }],
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  assertEquals((req.payload.buttons as Array<{ displayText: string }>)[0].displayText, 'Confirmar')
})

Deno.test('buildInteractivePayload - reply trunca title/footer além de 60 chars', () => {
  const longText = 'x'.repeat(80)
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply', title: longText, footer: longText,
    buttons: [{ kind: 'reply', label: 'A', id: 'a' }],
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  assertEquals([...(req.payload.title as string)].length, 60)
  assertEquals([...(req.payload.footer as string)].length, 60)
})

Deno.test('buildInteractivePayload - pix trunca merchantName pós-interpolação além de 25 chars', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'pix',
    buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'Empresa Muito Grande de Serviços Ltda', keyType: 'cpf', key: '12345678900' }],
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  const name = (req.payload.buttons as Array<{ name: string }>)[0].name
  assertEquals([...name].length <= 25, true)
})

Deno.test('buildInteractivePayload - list row title/description truncados pós-interpolação', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'list',
    list: {
      buttonText: 'x'.repeat(30),
      sections: [{ title: 'Opções', rows: [{
        title: 'x'.repeat(40), description: 'x'.repeat(100), rowId: 'row_a',
      }] }],
    },
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  const row = (req.payload.sections as Array<{ rows: Array<{ title: string; description: string }> }>)[0].rows[0]
  assertEquals([...row.title].length, 24)
  assertEquals([...row.description].length, 72)
  assertEquals([...(req.payload.buttonText as string)].length, 20)
})

Deno.test('buildInteractivePayload - preserva emoji intacto ao truncar (code points, não UTF-16)', () => {
  // "✅" fora do BMP conta 1 code point mas 2 unidades UTF-16 — truncar por
  // .length (não [...s].length) cortaria o emoji pela metade.
  const label = '✅' + 'a'.repeat(19) // 20 code points exatos
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [{ kind: 'reply', label, id: 'a' }],
  }
  const req = buildInteractivePayload(msg, '5511999998888', 'corpo', 0)
  assertEquals((req.payload.buttons as Array<{ displayText: string }>)[0].displayText, label)
})
