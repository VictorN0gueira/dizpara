import { describe, it, expect } from 'vitest'
import { validateInteractiveForMeta, buildMetaInteractiveMessage } from '../meta'
import type { InteractiveMessage } from '../types'

// Mesma tabela de casos de supabase/functions/_shared/whatsapp/
// meta-interactive-validate.test.ts + meta-interactive-build.test.ts (Deno)
// — é isso que prova que o espelho não derivou.

describe('validateInteractiveForMeta', () => {
  function issuePaths(msg: InteractiveMessage): string[] {
    return validateInteractiveForMeta(msg).map(i => i.path)
  }

  it('PIX é sempre rejeitado (kind não suportado pela Meta)', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'pix', buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'X', keyType: 'cpf', key: '123' }] }
    const issues = validateInteractiveForMeta(msg)
    expect(issues.length).toBe(1)
    expect(issues[0].path).toBe('kind')
  })

  it('Enquete é sempre rejeitada (kind não suportado pela Meta)', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'poll', poll: { question: 'Q?', options: [{ id: '1', text: 'a' }, { id: '2', text: 'b' }], selectableCount: 1 } }
    expect(issuePaths(msg)).toEqual(['kind'])
  })

  it('reply com 3 botões (fixture real F1) é válido', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'Tenho interesse', id: 'dzp1.0.interessado' },
        { kind: 'reply', label: 'Talvez depois', id: 'dzp1.1.-' },
        { kind: 'reply', label: 'Id longo', id: 'dzp1.0.' + 'x'.repeat(243) },
      ],
    }
    expect(validateInteractiveForMeta(msg)).toEqual([])
  })

  it('reply com 4 botões excede o máximo de 3 da Meta', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'a', id: '1' }, { kind: 'reply', label: 'b', id: '2' },
        { kind: 'reply', label: 'c', id: '3' }, { kind: 'reply', label: 'd', id: '4' },
      ],
    }
    expect(issuePaths(msg)).toEqual(['buttons'])
  })

  it('cta com botão de copiar código é sempre rejeitado (Meta livre não suporta)', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'cta', buttons: [{ kind: 'copy', label: 'Copiar', copyCode: 'X' }] }
    const issues = validateInteractiveForMeta(msg)
    expect(issues.some(i => i.message.includes('copiar código'))).toBe(true)
  })

  it('cta com exatamente 1 botão de link (fixture real F3) é válido', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'cta', buttons: [{ kind: 'url', label: 'Abrir site', url: 'https://dizpara.com' }] }
    expect(validateInteractiveForMeta(msg)).toEqual([])
  })

  it('cta com 2 botões de link excede o máximo de 1 da Meta (Evolution aceitaria)', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'cta', buttons: [{ kind: 'url', label: 'a', url: 'https://a.com' }, { kind: 'url', label: 'b', url: 'https://b.com' }] }
    expect(issuePaths(msg)).toEqual(['buttons'])
  })

  it('lista com 3 linhas em 2 seções (fixture real F2) é válida', () => {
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
    expect(validateInteractiveForMeta(msg)).toEqual([])
  })

  it('lista com 11 linhas no total excede o limite da Meta (Evolution aceitaria, por seção)', () => {
    const rows = Array.from({ length: 11 }, (_, i) => ({ title: `Item ${i}`, rowId: `id${i}` }))
    const msg: InteractiveMessage = { v: 1, kind: 'list', list: { buttonText: 'Ver', sections: [{ title: 'Tudo', rows }] } }
    expect(issuePaths(msg).includes('list.sections')).toBe(true)
  })

  it('carrossel com 2 cards, todos cta_url (fixture real F4) é válido', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'carousel',
      carousel: { cards: [
        { body: 'Card 1', imageUrl: 'https://dizpara.com/x.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://dizpara.com/?c=0' }] },
        { body: 'Card 2', imageUrl: 'https://dizpara.com/x.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://dizpara.com/?c=1' }] },
      ] },
    }
    expect(validateInteractiveForMeta(msg)).toEqual([])
  })

  it('carrossel com 2 cards, todos quick_reply (fixture real F5) é válido', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'carousel',
      carousel: { cards: [
        { body: 'Card 1', imageUrl: 'https://dizpara.com/x.png', buttons: [{ kind: 'reply', label: 'Quero', id: 'dzp1.0.quero' }] },
        { body: 'Card 2', imageUrl: 'https://dizpara.com/x.png', buttons: [{ kind: 'reply', label: 'Quero', id: 'dzp1.1.quero' }] },
      ] },
    }
    expect(validateInteractiveForMeta(msg)).toEqual([])
  })

  it('carrossel misturando url e reply entre cards é rejeitado (Evolution aceitaria)', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'carousel',
      carousel: { cards: [
        { body: 'Card 1', imageUrl: 'https://x.com/a.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://x.com' }] },
        { body: 'Card 2', imageUrl: 'https://x.com/b.png', buttons: [{ kind: 'reply', label: 'Quero', id: '1' }] },
      ] },
    }
    expect(issuePaths(msg).includes('carousel.cards')).toBe(true)
  })

  it('carrossel com 2 botões no mesmo card excede o máximo de 1 da Meta', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'carousel',
      carousel: { cards: [
        { body: 'Card 1', imageUrl: 'https://x.com/a.png', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }, { kind: 'url', label: 'b', url: 'https://y.com' }] },
        { body: 'Card 2', imageUrl: 'https://x.com/b.png', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }] },
      ] },
    }
    expect(issuePaths(msg).includes('carousel.cards[0].buttons')).toBe(true)
  })

  it('carrossel com card sem imagem nem vídeo é rejeitado', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'carousel',
      carousel: { cards: [
        { body: 'Card 1', imageUrl: '', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }] },
        { body: 'Card 2', imageUrl: 'https://x.com/b.png', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }] },
      ] },
    }
    expect(issuePaths(msg).includes('carousel.cards[0].header')).toBe(true)
  })

  it('carrossel com card usando videoUrl (sem imageUrl) é aceito', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'carousel',
      carousel: { cards: [
        { body: 'Card 1', imageUrl: '', videoUrl: 'https://x.com/v.mp4', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }] },
        { body: 'Card 2', imageUrl: 'https://x.com/b.png', buttons: [{ kind: 'url', label: 'a', url: 'https://x.com' }] },
      ] },
    }
    expect(issuePaths(msg).includes('carousel.cards[0].header')).toBe(false)
  })

  it('location com coordenadas válidas é aceita', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: -8.05, longitude: -34.9 } }
    expect(validateInteractiveForMeta(msg)).toEqual([])
  })

  it('location com latitude fora do intervalo é rejeitada', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: 200, longitude: 0 } }
    expect(issuePaths(msg).includes('location.latitude')).toBe(true)
  })

  it('contact sem nenhum contato é rejeitado', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'contact', contact: { contacts: [] } }
    expect(issuePaths(msg).includes('contact.contacts')).toBe(true)
  })
})

describe('buildMetaInteractiveMessage', () => {
  it('reply produz exatamente o payload aceito no spike F1', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'reply',
      buttons: [
        { kind: 'reply', label: 'Tenho interesse', id: 'dzp1.0.interessado' },
        { kind: 'reply', label: 'Talvez depois', id: 'dzp1.1.-' },
        { kind: 'reply', label: 'Id longo', id: 'dzp1.0.' + 'x'.repeat(243) },
      ],
    }
    const result = buildMetaInteractiveMessage(msg, 'Spike DizPara F1: botoes livres (3).')
    expect(result).toEqual({
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: 'Spike DizPara F1: botoes livres (3).' },
        action: { buttons: [
          { type: 'reply', reply: { id: 'dzp1.0.interessado', title: 'Tenho interesse' } },
          { type: 'reply', reply: { id: 'dzp1.1.-', title: 'Talvez depois' } },
          { type: 'reply', reply: { id: 'dzp1.0.' + 'x'.repeat(243), title: 'Id longo' } },
        ] },
      },
    })
  })

  it('list produz exatamente o payload aceito no spike F2', () => {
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
    const result = buildMetaInteractiveMessage(msg, 'Spike DizPara F2: lista livre.')
    expect(result).toEqual({
      type: 'interactive',
      interactive: {
        type: 'list',
        body: { text: 'Spike DizPara F2: lista livre.' },
        action: {
          button: 'Ver opcoes',
          sections: [
            { title: 'Planos', rows: [{ id: 'dzp1.0.basico', title: 'Basico', description: 'Plano de entrada' }, { id: 'dzp1.1.pro', title: 'Pro' }] },
            { title: 'Outros', rows: [{ id: 'dzp1.2.parar', title: 'Nao quero' }] },
          ],
        },
      },
    })
  })

  it('cta produz exatamente o payload aceito no spike F3', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'cta', buttons: [{ kind: 'url', label: 'Abrir site', url: 'https://dizpara.com' }] }
    const result = buildMetaInteractiveMessage(msg, 'Spike DizPara F3: botao de link livre.')
    expect(result).toEqual({
      type: 'interactive',
      interactive: {
        type: 'cta_url',
        body: { text: 'Spike DizPara F3: botao de link livre.' },
        action: { name: 'cta_url', parameters: { display_text: 'Abrir site', url: 'https://dizpara.com' } },
      },
    })
  })

  it('carousel cta_url produz exatamente o payload aceito no spike F4', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'carousel',
      carousel: { cards: [
        { body: 'Card 1 do carrossel livre.', imageUrl: 'https://dizpara.com/og-image.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://dizpara.com/?c=0' }] },
        { body: 'Card 2 do carrossel livre.', imageUrl: 'https://dizpara.com/og-image.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://dizpara.com/?c=1' }] },
      ] },
    }
    const result = buildMetaInteractiveMessage(msg, 'Spike DizPara F4: carrossel livre com link.')
    expect(result).toEqual({
      type: 'interactive',
      interactive: {
        type: 'carousel',
        body: { text: 'Spike DizPara F4: carrossel livre com link.' },
        action: { cards: [
          { card_index: 0, type: 'cta_url', header: { type: 'image', image: { link: 'https://dizpara.com/og-image.png' } }, body: { text: 'Card 1 do carrossel livre.' }, action: { name: 'cta_url', parameters: { display_text: 'Ver', url: 'https://dizpara.com/?c=0' } } },
          { card_index: 1, type: 'cta_url', header: { type: 'image', image: { link: 'https://dizpara.com/og-image.png' } }, body: { text: 'Card 2 do carrossel livre.' }, action: { name: 'cta_url', parameters: { display_text: 'Ver', url: 'https://dizpara.com/?c=1' } } },
        ] },
      },
    })
  })

  it('carousel quick_reply produz exatamente o payload aceito no spike F5', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'carousel',
      carousel: { cards: [
        { body: 'Card 1 com botao.', imageUrl: 'https://dizpara.com/og-image.png', buttons: [{ kind: 'reply', label: 'Quero', id: 'dzp1.0.quero' }] },
        { body: 'Card 2 com botao.', imageUrl: 'https://dizpara.com/og-image.png', buttons: [{ kind: 'reply', label: 'Quero', id: 'dzp1.1.quero' }] },
      ] },
    }
    const result = buildMetaInteractiveMessage(msg, 'Spike DizPara F5: carrossel livre com resposta rapida.')
    expect(result).toEqual({
      type: 'interactive',
      interactive: {
        type: 'carousel',
        body: { text: 'Spike DizPara F5: carrossel livre com resposta rapida.' },
        action: { cards: [
          { card_index: 0, type: 'button', header: { type: 'image', image: { link: 'https://dizpara.com/og-image.png' } }, body: { text: 'Card 1 com botao.' }, action: { buttons: [{ type: 'quick_reply', quick_reply: { id: 'dzp1.0.quero', title: 'Quero' } }] } },
          { card_index: 1, type: 'button', header: { type: 'image', image: { link: 'https://dizpara.com/og-image.png' } }, body: { text: 'Card 2 com botao.' }, action: { buttons: [{ type: 'quick_reply', quick_reply: { id: 'dzp1.1.quero', title: 'Quero' } }] } },
        ] },
      },
    })
  })

  it('carousel usa media.id quando fornecido, em vez de link', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'carousel',
      carousel: { cards: [
        { body: 'Card 1', imageUrl: 'https://dizpara.com/x.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://x.com' }] },
        { body: 'Card 2', imageUrl: 'https://dizpara.com/y.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://y.com' }] },
      ] },
    }
    const result = buildMetaInteractiveMessage(msg, 'texto', [{ format: 'image', id: 'media123' }])
    const cards = (result.interactive as { action: { cards: { header: unknown }[] } }).action.cards
    expect(cards[0].header).toEqual({ type: 'image', image: { id: 'media123' } })
  })

  it('card com videoUrl (sem imageUrl) usa header de vídeo', () => {
    const msg: InteractiveMessage = {
      v: 1, kind: 'carousel',
      carousel: { cards: [
        { body: 'Card 1', imageUrl: '', videoUrl: 'https://dizpara.com/v.mp4', buttons: [{ kind: 'url', label: 'Ver', url: 'https://x.com' }] },
        { body: 'Card 2', imageUrl: 'https://dizpara.com/y.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://y.com' }] },
      ] },
    }
    const result = buildMetaInteractiveMessage(msg, 'texto')
    const cards = (result.interactive as { action: { cards: { header: unknown }[] } }).action.cards
    expect(cards[0].header).toEqual({ type: 'video', video: { link: 'https://dizpara.com/v.mp4' } })
  })

  it('title/footer viram header de texto / footer.text quando presentes', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'reply', title: 'Título', footer: 'Rodapé', buttons: [{ kind: 'reply', label: 'Ok', id: '1' }] }
    const result = buildMetaInteractiveMessage(msg, 'corpo')
    const interactive = result.interactive as Record<string, unknown>
    expect(interactive.header).toEqual({ type: 'text', text: 'Título' })
    expect(interactive.footer).toEqual({ text: 'Rodapé' })
  })

  it('location monta o formato oficial (não testado ao vivo)', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: -8.05, longitude: -34.9, name: 'Recife' } }
    const result = buildMetaInteractiveMessage(msg, 'corpo')
    expect(result).toEqual({ type: 'location', location: { latitude: -8.05, longitude: -34.9, name: 'Recife' } })
  })

  it('contact monta o formato oficial (não testado ao vivo)', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'contact', contact: { contacts: [{ fullName: 'Maria Silva', phone: '5581999999999', email: 'a@b.com' }] } }
    const result = buildMetaInteractiveMessage(msg, 'corpo')
    expect(result).toEqual({
      type: 'contacts',
      contacts: [{ name: { formatted_name: 'Maria Silva', first_name: 'Maria' }, phones: [{ phone: '5581999999999' }], emails: [{ email: 'a@b.com' }] }],
    })
  })

  it('kind não suportado (pix) lança erro explícito', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'pix', buttons: [] }
    expect(() => buildMetaInteractiveMessage(msg, 'x')).toThrow()
  })
})
