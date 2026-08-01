import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { buildFallbackText } from './interactive-fallback.ts'
import type { InteractiveMessage } from './interactive-types.ts'

Deno.test('buildFallbackText - reply: numera as opções e não resolve {nome}', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [
      { kind: 'reply', label: '✅ Confirmar', id: 'opt_confirm' },
      { kind: 'reply', label: '❌ Cancelar', id: 'opt_cancel' },
      { kind: 'reply', label: '🤔 Talvez', id: 'opt_maybe' },
    ],
  }
  const text = buildFallbackText('Olá {nome}, tudo bem?', msg)
  assertEquals(text.includes('{nome}'), true) // não resolvido aqui — é o sender que faz isso
  assertEquals(text.includes('1️⃣ ✅ Confirmar'), true)
  assertEquals(text.includes('2️⃣ ❌ Cancelar'), true)
  assertEquals(text.includes('3️⃣ 🤔 Talvez'), true)
  assertEquals(text.includes('Responda com o número da opção.'), true)
})

Deno.test('buildFallbackText - cta: url vira link cru, copy vira código', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'cta',
    buttons: [
      { kind: 'url', label: 'Abrir site', url: 'https://example.com' },
      { kind: 'copy', label: 'Copiar PIX', copyCode: '00020126...' },
    ],
  }
  const text = buildFallbackText('Confira', msg)
  assertEquals(text.includes('🔗 Abrir site: https://example.com'), true)
  assertEquals(text.includes('📋 Copiar PIX: 00020126...'), true)
})

Deno.test('buildFallbackText - pix: mostra chave e favorecido', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'pix',
    buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'Empresa X', keyType: 'random', key: 'abc-123' }],
  }
  const text = buildFallbackText('Pague aqui', msg)
  assertEquals(text.includes('abc-123'), true)
  assertEquals(text.includes('Empresa X'), true)
  assertEquals(text.includes('random'), true)
})

Deno.test('buildFallbackText - list: numeração é CONTÍNUA entre seções', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'list',
    list: {
      buttonText: 'Ver opções',
      sections: [
        { title: 'Bebidas', rows: [{ title: 'Coca-Cola', rowId: 'coca' }, { title: 'Suco', rowId: 'suco' }] },
        { title: 'Lanches', rows: [{ title: 'X-Burger', rowId: 'xburger' }] },
      ],
    },
  }
  const text = buildFallbackText('Escolha um item', msg)
  assertEquals(text.includes('1️⃣ Coca-Cola'), true)
  assertEquals(text.includes('2️⃣ Suco'), true)
  assertEquals(text.includes('3️⃣ X-Burger'), true) // contínuo, não reinicia em 1 na 2ª seção
})

Deno.test('buildFallbackText - mais de 10 opções usa "11." em vez de emoji', () => {
  const rows = Array.from({ length: 11 }, (_, i) => ({ title: `Item ${i + 1}`, rowId: `r${i + 1}` }))
  const msg: InteractiveMessage = {
    v: 1, kind: 'list',
    list: { buttonText: 'Ver', sections: [{ title: 'Tudo', rows }] },
  }
  const text = buildFallbackText('Escolha', msg)
  assertEquals(text.includes('🔟 Item 10'), true)
  assertEquals(text.includes('11. Item 11'), true)
})

Deno.test('buildFallbackText - carousel: um bloco por card, numerado', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: {
      cards: [
        { body: 'Produto A', footer: 'R$ 99,90', imageUrl: 'https://x.com/a.jpg', buttons: [{ kind: 'url', label: 'Comprar', url: 'https://x.com/a' }] },
        { body: 'Produto B', footer: 'R$ 149,90', imageUrl: 'https://x.com/b.jpg', buttons: [{ kind: 'reply', label: 'Quero!', id: 'prod_b' }] },
      ],
    },
  }
  const text = buildFallbackText('Catálogo da semana', msg)
  assertEquals(text.includes('1. Produto A'), true)
  assertEquals(text.includes('2. Produto B'), true)
  assertEquals(text.includes('🔗 Comprar: https://x.com/a'), true)
})

Deno.test('buildFallbackText - poll: pergunta + opções numeradas', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'poll',
    poll: { question: 'Qual sua preferência?', options: [{ id: 'a', text: 'Manhã' }, { id: 'b', text: 'Tarde' }], selectableCount: 1 },
  }
  const text = buildFallbackText('', msg)
  assertEquals(text.includes('Qual sua preferência?'), true)
  assertEquals(text.includes('1️⃣ Manhã'), true)
  assertEquals(text.includes('2️⃣ Tarde'), true)
})

Deno.test('buildFallbackText - location: monta link do Google Maps', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'location',
    location: { latitude: -23.55, longitude: -46.63, name: 'Loja Centro', address: 'Rua X, 123' },
  }
  const text = buildFallbackText('', msg)
  assertEquals(text.includes('https://maps.google.com/?q=-23.55,-46.63'), true)
  assertEquals(text.includes('Loja Centro'), true)
})

Deno.test('buildFallbackText - contact: um bloco por contato', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'contact',
    contact: { contacts: [{ fullName: 'Fulano de Tal', phone: '+5511999999999', organization: 'Empresa X' }] },
  }
  const text = buildFallbackText('', msg)
  assertEquals(text.includes('👤 Fulano de Tal'), true)
  assertEquals(text.includes('📞 +5511999999999'), true)
})

Deno.test('buildFallbackText - fallbackText explícito sobrescreve tudo', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    fallbackText: 'Texto customizado pelo usuário.',
    buttons: [{ kind: 'reply', label: 'X', id: 'x' }],
  }
  const text = buildFallbackText('corpo original', msg)
  assertEquals(text, 'Texto customizado pelo usuário.')
})

Deno.test('buildFallbackText - função é pura: mesma entrada sempre produz a mesma saída', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [{ kind: 'reply', label: 'A', id: 'a' }],
  }
  const t1 = buildFallbackText('oi', msg)
  const t2 = buildFallbackText('oi', msg)
  assertEquals(t1, t2)
})

// Fase 24.6 (Ultimate Code Review): carousel/contact descartavam o footer do
// envelope; poll/location descartavam title E footer — um carrossel com
// rodapé "Promoção válida até 31/08" degradava perdendo a ressalva de prazo.

Deno.test('buildFallbackText - carousel preserva title e footer do envelope', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel', title: 'Catálogo', footer: 'Promoção válida até 31/08',
    carousel: { cards: [{ body: 'Produto A', imageUrl: 'https://x.com/a.jpg', buttons: [] }] },
  }
  const text = buildFallbackText('Confira', msg)
  assertEquals(text.includes('Catálogo'), true)
  assertEquals(text.includes('Promoção válida até 31/08'), true)
})

Deno.test('buildFallbackText - contact preserva footer do envelope', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'contact', footer: 'Horário de atendimento: 9h-18h',
    contact: { contacts: [{ fullName: 'Fulano', phone: '+5511999999999' }] },
  }
  const text = buildFallbackText('', msg)
  assertEquals(text.includes('Horário de atendimento: 9h-18h'), true)
})

Deno.test('buildFallbackText - poll preserva title e footer do envelope', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'poll', title: 'Enquete rápida', footer: 'Responda até sexta',
    poll: { question: 'Qual sua preferência?', options: [{ id: 'a', text: 'Manhã' }], selectableCount: 1 },
  }
  const text = buildFallbackText('', msg)
  assertEquals(text.includes('Enquete rápida'), true)
  assertEquals(text.includes('Responda até sexta'), true)
})

Deno.test('buildFallbackText - location preserva title e footer do envelope', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'location', title: 'Nossa loja', footer: 'Aberto todos os dias',
    location: { latitude: -23.55, longitude: -46.63 },
  }
  const text = buildFallbackText('', msg)
  assertEquals(text.includes('Nossa loja'), true)
  assertEquals(text.includes('Aberto todos os dias'), true)
})

// Fase 24.3 (ALTO): lista com muitas seções/linhas pode gerar um fallback
// maior que o limite de texto do WhatsApp — sem cap, o próprio fallback
// falha no envio e não há mais nada pra degradar.

Deno.test('buildFallbackText - trunca em 4096 code points com aviso explícito', () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ title: `Item número ${i + 1} bem grande pra estourar o limite`, rowId: `r${i + 1}` }))
  const msg: InteractiveMessage = {
    v: 1, kind: 'list',
    list: { buttonText: 'Ver', sections: [{ title: 'Tudo', rows }] },
  }
  const text = buildFallbackText('Escolha um item', msg)
  assertEquals([...text].length <= 4096, true)
  assertEquals(text.includes('[mensagem truncada'), true)
})

Deno.test('buildFallbackText - texto curto não é truncado nem ganha aviso', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [{ kind: 'reply', label: 'A', id: 'a' }],
  }
  const text = buildFallbackText('corpo curto', msg)
  assertEquals(text.includes('[mensagem truncada'), false)
})
