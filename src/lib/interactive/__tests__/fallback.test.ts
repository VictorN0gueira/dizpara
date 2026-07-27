import { describe, it, expect } from 'vitest'
import { buildFallbackText } from '../fallback'
import type { InteractiveMessage } from '../types'

// Mesma tabela de casos de supabase/functions/_shared/interactive-fallback.test.ts
// (Deno) — é isso que prova que o espelho não derivou.

describe('buildFallbackText', () => {
  it('reply: numera as opções e não resolve {nome}', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: '✅ Confirmar', id: 'opt_confirm' },
        { kind: 'reply', label: '❌ Cancelar', id: 'opt_cancel' },
        { kind: 'reply', label: '🤔 Talvez', id: 'opt_maybe' },
      ],
    }
    const text = buildFallbackText('Olá {nome}, tudo bem?', msg)
    expect(text).toContain('{nome}')
    expect(text).toContain('1️⃣ ✅ Confirmar')
    expect(text).toContain('2️⃣ ❌ Cancelar')
    expect(text).toContain('3️⃣ 🤔 Talvez')
    expect(text).toContain('Responda com o número da opção.')
  })

  it('cta: url vira link cru, copy vira código', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'cta',
      buttons: [
        { kind: 'url', label: 'Abrir site', url: 'https://example.com' },
        { kind: 'copy', label: 'Copiar PIX', copyCode: '00020126...' },
      ],
    }
    const text = buildFallbackText('Confira', msg)
    expect(text).toContain('🔗 Abrir site: https://example.com')
    expect(text).toContain('📋 Copiar PIX: 00020126...')
  })

  it('pix: mostra chave e favorecido', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'pix',
      buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'Empresa X', keyType: 'random', key: 'abc-123' }],
    }
    const text = buildFallbackText('Pague aqui', msg)
    expect(text).toContain('abc-123')
    expect(text).toContain('Empresa X')
    expect(text).toContain('random')
  })

  it('list: numeração é CONTÍNUA entre seções', () => {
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
    expect(text).toContain('1️⃣ Coca-Cola')
    expect(text).toContain('2️⃣ Suco')
    expect(text).toContain('3️⃣ X-Burger')
  })

  it('mais de 10 opções usa "11." em vez de emoji', () => {
    const rows = Array.from({ length: 11 }, (_, i) => ({ title: `Item ${i + 1}`, rowId: `r${i + 1}` }))
    const msg: InteractiveMessage = {
      v: 1, kind: 'list',
      list: { buttonText: 'Ver', sections: [{ title: 'Tudo', rows }] },
    }
    const text = buildFallbackText('Escolha', msg)
    expect(text).toContain('🔟 Item 10')
    expect(text).toContain('11. Item 11')
  })

  it('carousel: um bloco por card, numerado', () => {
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
    expect(text).toContain('1. Produto A')
    expect(text).toContain('2. Produto B')
    expect(text).toContain('🔗 Comprar: https://x.com/a')
  })

  it('poll: pergunta + opções numeradas', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'poll',
      poll: { question: 'Qual sua preferência?', options: [{ id: 'a', text: 'Manhã' }, { id: 'b', text: 'Tarde' }], selectableCount: 1 },
    }
    const text = buildFallbackText('', msg)
    expect(text).toContain('Qual sua preferência?')
    expect(text).toContain('1️⃣ Manhã')
    expect(text).toContain('2️⃣ Tarde')
  })

  it('location: monta link do Google Maps', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'location',
      location: { latitude: -23.55, longitude: -46.63, name: 'Loja Centro', address: 'Rua X, 123' },
    }
    const text = buildFallbackText('', msg)
    expect(text).toContain('https://maps.google.com/?q=-23.55,-46.63')
    expect(text).toContain('Loja Centro')
  })

  it('contact: um bloco por contato', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'contact',
      contact: { contacts: [{ fullName: 'Fulano de Tal', phone: '+5511999999999', organization: 'Empresa X' }] },
    }
    const text = buildFallbackText('', msg)
    expect(text).toContain('👤 Fulano de Tal')
    expect(text).toContain('📞 +5511999999999')
  })

  it('fallbackText explícito sobrescreve tudo', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'reply',
      fallbackText: 'Texto customizado pelo usuário.',
      buttons: [{ kind: 'reply', label: 'X', id: 'x' }],
    }
    const text = buildFallbackText('corpo original', msg)
    expect(text).toBe('Texto customizado pelo usuário.')
  })

  it('é pura: mesma entrada sempre produz a mesma saída', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'reply',
      buttons: [{ kind: 'reply', label: 'A', id: 'a' }],
    }
    expect(buildFallbackText('oi', msg)).toBe(buildFallbackText('oi', msg))
  })
})
