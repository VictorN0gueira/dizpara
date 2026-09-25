import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { validateInteractiveForMeta } from './meta-interactive-validate.ts'
import type { InteractiveMessage } from '../interactive-types.ts'

function issuePaths(msg: InteractiveMessage): string[] {
  return validateInteractiveForMeta(msg).map(i => i.path)
}

Deno.test('validateInteractiveForMeta - PIX é sempre rejeitado (kind não suportado pela Meta)', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'pix', buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'X', keyType: 'cpf', key: '123' }] }
  const issues = validateInteractiveForMeta(msg)
  assertEquals(issues.length, 1)
  assertEquals(issues[0].path, 'kind')
})

Deno.test('validateInteractiveForMeta - Enquete é sempre rejeitada (kind não suportado pela Meta)', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'poll', poll: { question: 'Q?', options: [{ id: '1', text: 'a' }, { id: '2', text: 'b' }], selectableCount: 1 } }
  assertEquals(issuePaths(msg), ['kind'])
})

Deno.test('validateInteractiveForMeta - reply com 3 botões (fixture real F1) é válido', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [
      { kind: 'reply', label: 'Tenho interesse', id: 'dzp1.0.interessado' },
      { kind: 'reply', label: 'Talvez depois', id: 'dzp1.1.-' },
      { kind: 'reply', label: 'Id longo', id: 'dzp1.0.' + 'x'.repeat(243) },
    ],
  }
  assertEquals(validateInteractiveForMeta(msg), [])
})

Deno.test('validateInteractiveForMeta - reply com 4 botões excede o máximo de 3 da Meta', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [
      { kind: 'reply', label: 'a', id: '1' }, { kind: 'reply', label: 'b', id: '2' },
      { kind: 'reply', label: 'c', id: '3' }, { kind: 'reply', label: 'd', id: '4' },
    ],
  }
  assertEquals(issuePaths(msg), ['buttons'])
})

Deno.test('validateInteractiveForMeta - cta com botão de copiar código é sempre rejeitado (Meta livre não suporta)', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'cta', buttons: [{ kind: 'copy', label: 'Copiar', copyCode: 'X' }] }
  const issues = validateInteractiveForMeta(msg)
  assertEquals(issues.some(i => i.message.includes('copiar código')), true)
})

Deno.test('validateInteractiveForMeta - cta com exatamente 1 botão de link (fixture real F3) é válido', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'cta', buttons: [{ kind: 'url', label: 'Abrir site', url: 'https://dizpara.com' }] }
  assertEquals(validateInteractiveForMeta(msg), [])
})

Deno.test('validateInteractiveForMeta - cta com 2 botões de link excede o máximo de 1 da Meta (Evolution aceitaria)', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'cta', buttons: [{ kind: 'url', label: 'a', url: 'https://a.com' }, { kind: 'url', label: 'b', url: 'https://b.com' }] }
  assertEquals(issuePaths(msg), ['buttons'])
})

Deno.test('validateInteractiveForMeta - lista com 3 linhas em 2 seções (fixture real F2) é válida', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'list',
    list: {
      buttonText: 'Ver opcoes',
      sections: [
        { title: 'Planos', rows: [{ title: 'Basico', description: 'Plano de entrada', rowId: 'dzp1.0.basico' }, { title: 'Pro', rowId: 'dzp1.1.pro' }] },
        { title: 'Outros', rows: [{ title: 'Nao quero', rowId: 'dzp1.2.parar' }] },
      ],
    },
  }
  assertEquals(validateInteractiveForMeta(msg), [])
})

Deno.test('validateInteractiveForMeta - lista com 11 linhas no total excede o limite da Meta (Evolution aceitaria, por seção)', () => {
  const rows = Array.from({ length: 11 }, (_, i) => ({ title: `Item ${i}`, rowId: `id${i}` }))
  const msg: InteractiveMessage = { v: 1, kind: 'list', list: { buttonText: 'Ver', sections: [{ title: 'Tudo', rows }] } }
  assertEquals(issuePaths(msg).includes('list.sections'), true)
})

Deno.test('validateInteractiveForMeta - carrossel com 2 cards, todos cta_url (fixture real F4) é válido', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: 'https://dizpara.com/x.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://dizpara.com/?c=0' }] },
      { body: 'Card 2', imageUrl: 'https://dizpara.com/x.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://dizpara.com/?c=1' }] },
    ] },
  }
  assertEquals(validateInteractiveForMeta(msg), [])
})

Deno.test('validateInteractiveForMeta - carrossel com 2 cards, todos quick_reply (fixture real F5) é válido', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: 'https://dizpara.com/x.png', buttons: [{ kind: 'reply', label: 'Quero', id: 'dzp1.0.quero' }] },
      { body: 'Card 2', imageUrl: 'https://dizpara.com/x.png', buttons: [{ kind: 'reply', label: 'Quero', id: 'dzp1.1.quero' }] },
    ] },
  }
  assertEquals(validateInteractiveForMeta(msg), [])
})

Deno.test('validateInteractiveForMeta - carrossel misturando url e reply entre cards é rejeitado (Evolution aceitaria)', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: 'https://x.com/a.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://x.com' }] },
      { body: 'Card 2', imageUrl: 'https://x.com/b.png', buttons: [{ kind: 'reply', label: 'Quero', id: '1' }] },
    ] },
  }
  assertEquals(issuePaths(msg).includes('carousel.cards'), true)
})

Deno.test('validateInteractiveForMeta - carrossel com 2 botões no mesmo card excede o máximo de 1 da Meta', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: 'https://x.com/a.png', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }, { kind: 'url', label: 'b', url: 'https://y.com' }] },
      { body: 'Card 2', imageUrl: 'https://x.com/b.png', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }] },
    ] },
  }
  assertEquals(issuePaths(msg).includes('carousel.cards[0].buttons'), true)
})

Deno.test('validateInteractiveForMeta - carrossel com card sem imagem nem vídeo é rejeitado', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: '', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }] },
      { body: 'Card 2', imageUrl: 'https://x.com/b.png', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }] },
    ] },
  }
  assertEquals(issuePaths(msg).includes('carousel.cards[0].header'), true)
})

Deno.test('validateInteractiveForMeta - carrossel com card usando videoUrl (sem imageUrl) é aceito', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: '', videoUrl: 'https://x.com/v.mp4', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }] },
      { body: 'Card 2', imageUrl: 'https://x.com/b.png', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }] },
    ] },
  }
  assertEquals(issuePaths(msg).includes('carousel.cards[0].header'), false)
})

Deno.test('validateInteractiveForMeta - location com coordenadas válidas é aceita', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: -8.05, longitude: -34.9 } }
  assertEquals(validateInteractiveForMeta(msg), [])
})

Deno.test('validateInteractiveForMeta - location com latitude fora do intervalo é rejeitada', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: 200, longitude: 0 } }
  assertEquals(issuePaths(msg).includes('location.latitude'), true)
})

Deno.test('validateInteractiveForMeta - contact sem nenhum contato é rejeitado', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'contact', contact: { contacts: [] } }
  assertEquals(issuePaths(msg).includes('contact.contacts'), true)
})
