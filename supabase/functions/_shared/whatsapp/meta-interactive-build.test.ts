import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { buildMetaInteractiveMessage } from './meta-interactive-build.ts'
import type { InteractiveMessage } from '../interactive-types.ts'

// Todas as fixtures abaixo são o campo `interactive`/`type` exatamente como
// enviado (e aceito com HTTP 200 + wamid real) no spike F1-F5 do Bloco 0
// (scratchpad/spike_sends.py, função FREE) -- só omitindo
// messaging_product/recipient_type/to, que buildMetaInteractiveMessage não
// produz (são adicionados pelo chamador, sendViaMetaOfficial).

Deno.test('buildMetaInteractiveMessage - reply produz exatamente o payload aceito no spike F1', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'reply',
    buttons: [
      { kind: 'reply', label: 'Tenho interesse', id: 'dzp1.0.interessado' },
      { kind: 'reply', label: 'Talvez depois', id: 'dzp1.1.-' },
      { kind: 'reply', label: 'Id longo', id: 'dzp1.0.' + 'x'.repeat(243) },
    ],
  }
  const result = buildMetaInteractiveMessage(msg, 'Spike DizPara F1: botoes livres (3).')
  assertEquals(result, {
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

Deno.test('buildMetaInteractiveMessage - list produz exatamente o payload aceito no spike F2', () => {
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
  assertEquals(result, {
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

Deno.test('buildMetaInteractiveMessage - cta produz exatamente o payload aceito no spike F3', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'cta', buttons: [{ kind: 'url', label: 'Abrir site', url: 'https://dizpara.com' }] }
  const result = buildMetaInteractiveMessage(msg, 'Spike DizPara F3: botao de link livre.')
  assertEquals(result, {
    type: 'interactive',
    interactive: {
      type: 'cta_url',
      body: { text: 'Spike DizPara F3: botao de link livre.' },
      action: { name: 'cta_url', parameters: { display_text: 'Abrir site', url: 'https://dizpara.com' } },
    },
  })
})

Deno.test('buildMetaInteractiveMessage - carousel cta_url produz exatamente o payload aceito no spike F4', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1 do carrossel livre.', imageUrl: 'https://dizpara.com/og-image.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://dizpara.com/?c=0' }] },
      { body: 'Card 2 do carrossel livre.', imageUrl: 'https://dizpara.com/og-image.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://dizpara.com/?c=1' }] },
    ] },
  }
  const result = buildMetaInteractiveMessage(msg, 'Spike DizPara F4: carrossel livre com link.')
  assertEquals(result, {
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

Deno.test('buildMetaInteractiveMessage - carousel quick_reply produz exatamente o payload aceito no spike F5', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1 com botao.', imageUrl: 'https://dizpara.com/og-image.png', buttons: [{ kind: 'reply', label: 'Quero', id: 'dzp1.0.quero' }] },
      { body: 'Card 2 com botao.', imageUrl: 'https://dizpara.com/og-image.png', buttons: [{ kind: 'reply', label: 'Quero', id: 'dzp1.1.quero' }] },
    ] },
  }
  const result = buildMetaInteractiveMessage(msg, 'Spike DizPara F5: carrossel livre com resposta rapida.')
  assertEquals(result, {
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

Deno.test('buildMetaInteractiveMessage - carousel usa media.id quando fornecido, em vez de link', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: 'https://dizpara.com/x.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://x.com' }] },
      { body: 'Card 2', imageUrl: 'https://dizpara.com/y.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://y.com' }] },
    ] },
  }
  const result = buildMetaInteractiveMessage(msg, 'texto', [{ format: 'image', id: 'media123' }])
  const cards = (result.interactive as { action: { cards: { header: unknown }[] } }).action.cards
  assertEquals(cards[0].header, { type: 'image', image: { id: 'media123' } })
})

Deno.test('buildMetaInteractiveMessage - card com videoUrl (sem imageUrl) usa header de vídeo', () => {
  const msg: InteractiveMessage = {
    v: 1, kind: 'carousel',
    carousel: { cards: [
      { body: 'Card 1', imageUrl: '', videoUrl: 'https://dizpara.com/v.mp4', buttons: [{ kind: 'url', label: 'Ver', url: 'https://x.com' }] },
      { body: 'Card 2', imageUrl: 'https://dizpara.com/y.png', buttons: [{ kind: 'url', label: 'Ver', url: 'https://y.com' }] },
    ] },
  }
  const result = buildMetaInteractiveMessage(msg, 'texto')
  const cards = (result.interactive as { action: { cards: { header: unknown }[] } }).action.cards
  assertEquals(cards[0].header, { type: 'video', video: { link: 'https://dizpara.com/v.mp4' } })
})

Deno.test('buildMetaInteractiveMessage - title/footer viram header de texto / footer.text quando presentes', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'reply', title: 'Título', footer: 'Rodapé', buttons: [{ kind: 'reply', label: 'Ok', id: '1' }] }
  const result = buildMetaInteractiveMessage(msg, 'corpo')
  const interactive = result.interactive as Record<string, unknown>
  assertEquals(interactive.header, { type: 'text', text: 'Título' })
  assertEquals(interactive.footer, { text: 'Rodapé' })
})

Deno.test('buildMetaInteractiveMessage - location monta o formato oficial (não testado ao vivo)', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: -8.05, longitude: -34.9, name: 'Recife' } }
  const result = buildMetaInteractiveMessage(msg, 'corpo')
  assertEquals(result, { type: 'location', location: { latitude: -8.05, longitude: -34.9, name: 'Recife' } })
})

Deno.test('buildMetaInteractiveMessage - contact monta o formato oficial (não testado ao vivo)', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'contact', contact: { contacts: [{ fullName: 'Maria Silva', phone: '5581999999999', email: 'a@b.com' }] } }
  const result = buildMetaInteractiveMessage(msg, 'corpo')
  assertEquals(result, {
    type: 'contacts',
    contacts: [{ name: { formatted_name: 'Maria Silva', first_name: 'Maria' }, phones: [{ phone: '5581999999999' }], emails: [{ email: 'a@b.com' }] }],
  })
})

Deno.test('buildMetaInteractiveMessage - kind não suportado (pix) lança erro explícito', () => {
  const msg: InteractiveMessage = { v: 1, kind: 'pix', buttons: [] }
  let threw = false
  try { buildMetaInteractiveMessage(msg, 'x') } catch { threw = true }
  assertEquals(threw, true)
})
