// src/features/campaigns/components/preview/__tests__/previewAdapters.test.ts
import { describe, it, expect } from 'vitest'
import { fromTemplate, fromInteractive, fromPlainText } from '../previewAdapters'
import type { ParsedTemplate } from '@/shared/lib/whatsappTemplate/types'
import type { InteractiveMessage } from '@/shared/lib/interactive/types'

const EMPTY_TEMPLATE: ParsedTemplate = {
  header: null, body: 'corpo', bodyExample: [], bodyNamedExample: {}, footer: null,
  buttons: [], isCarousel: false, cards: [], unknownComponents: [],
}

describe('fromTemplate', () => {
  it('template só-texto vira bolha simples sem header/footer/botões', () => {
    expect(fromTemplate(EMPTY_TEMPLATE)).toEqual({ kind: 'bubble', header: null, body: 'corpo', footer: null, buttons: [] })
  })

  it('bodyOverride substitui o body cru do template', () => {
    // `fromTemplate` retorna PreviewMessage (união) -- PreviewLocation não
    // tem campo `body`, então TS bloqueia acesso direto a `.body` na união
    // (bug real do plano pego pelo `pnpm build`, corrigido aqui com
    // toMatchObject em vez de acessar a propriedade diretamente).
    expect(fromTemplate(EMPTY_TEMPLATE, 'ja resolvido')).toMatchObject({ body: 'ja resolvido' })
  })

  it('header de mídia usa exampleHandle como url; sem handle vira null (placeholder)', () => {
    const tpl: ParsedTemplate = { ...EMPTY_TEMPLATE, header: { format: 'IMAGE', exampleHandle: 'https://cdn.meta/x.png' } }
    expect(fromTemplate(tpl)).toMatchObject({ header: { kind: 'image', url: 'https://cdn.meta/x.png' } })
    const semHandle: ParsedTemplate = { ...EMPTY_TEMPLATE, header: { format: 'IMAGE' } }
    expect(fromTemplate(semHandle)).toMatchObject({ header: { kind: 'image', url: null } })
  })

  it('header de vídeo/documento nunca carrega url (sempre placeholder)', () => {
    const video: ParsedTemplate = { ...EMPTY_TEMPLATE, header: { format: 'VIDEO', exampleHandle: 'https://cdn.meta/v.mp4' } }
    expect(fromTemplate(video)).toMatchObject({ header: { kind: 'video' } })
    const doc: ParsedTemplate = { ...EMPTY_TEMPLATE, header: { format: 'DOCUMENT' } }
    expect(fromTemplate(doc)).toMatchObject({ header: { kind: 'document' } })
  })

  it('header de texto com variável mostra placeholder [exemplo] no lugar de {{1}}', () => {
    const tpl: ParsedTemplate = { ...EMPTY_TEMPLATE, header: { format: 'TEXT', text: 'Olá {{1}}', hasVariable: true } }
    expect(fromTemplate(tpl)).toMatchObject({ header: { kind: 'text', text: 'Olá [exemplo]' } })
  })

  it('template com botões mapeia os 4 tipos corretamente', () => {
    const tpl: ParsedTemplate = {
      ...EMPTY_TEMPLATE,
      buttons: [
        { kind: 'QUICK_REPLY', text: 'a' }, { kind: 'URL', text: 'b', url: 'https://x.com', hasVariable: false },
        { kind: 'PHONE_NUMBER', text: 'c', phoneNumber: '123' }, { kind: 'COPY_CODE', text: 'd', example: ['X'] },
      ],
    }
    expect(fromTemplate(tpl)).toMatchObject({
      buttons: [{ kind: 'reply', label: 'a' }, { kind: 'url', label: 'b' }, { kind: 'phone', label: 'c' }, { kind: 'copy', label: 'd' }],
    })
  })

  it('template carrossel vira PreviewCarousel com os cards mapeados', () => {
    const tpl: ParsedTemplate = {
      ...EMPTY_TEMPLATE, isCarousel: true, body: 'corpo do carrossel',
      cards: [{ header: { format: 'IMAGE', exampleHandle: 'https://x.com/a.png' }, body: 'card1', buttons: [{ kind: 'QUICK_REPLY', text: 'q' }] }],
    }
    expect(fromTemplate(tpl)).toEqual({
      kind: 'carousel', body: 'corpo do carrossel',
      cards: [{ header: { kind: 'image', url: 'https://x.com/a.png' }, body: 'card1', buttons: [{ kind: 'reply', label: 'q' }] }],
    })
  })

  it('headerMediaUrlOverride tem prioridade sobre exampleHandle (preview local antes do submit)', () => {
    const tpl: ParsedTemplate = { ...EMPTY_TEMPLATE, header: { format: 'IMAGE', exampleHandle: 'https://meta.cdn/x.png' } }
    expect(fromTemplate(tpl, undefined, 'https://local.signed/preview.png')).toMatchObject({ header: { kind: 'image', url: 'https://local.signed/preview.png' } })
  })

  it('cardMediaUrlOverrides aplica por índice, mantendo exampleHandle nos cards sem override', () => {
    const tpl: ParsedTemplate = {
      ...EMPTY_TEMPLATE, isCarousel: true,
      cards: [
        { header: { format: 'IMAGE', exampleHandle: 'https://meta.cdn/a.png' }, body: 'c1', buttons: [] },
        { header: { format: 'IMAGE', exampleHandle: 'https://meta.cdn/b.png' }, body: 'c2', buttons: [] },
      ],
    }
    const result = fromTemplate(tpl, undefined, undefined, ['https://local.signed/a.png', undefined])
    expect(result).toMatchObject({ cards: [{ header: { url: 'https://local.signed/a.png' } }, { header: { url: 'https://meta.cdn/b.png' } }] })
  })
})

describe('fromInteractive', () => {
  it('reply vira bolha com botões mapeados', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'reply', buttons: [{ kind: 'reply', label: 'Ok', id: '1' }] }
    expect(fromInteractive(msg, 'corpo resolvido')).toEqual({ kind: 'bubble', header: null, body: 'corpo resolvido', footer: null, buttons: [{ kind: 'reply', label: 'Ok' }] })
  })

  it('title vira header de texto', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'cta', title: 'Título', buttons: [{ kind: 'url', label: 'Ver', url: 'https://x.com' }] }
    expect(fromInteractive(msg, 'corpo')).toMatchObject({ header: { kind: 'text', text: 'Título' } })
  })

  it('list vira PreviewList com seções/linhas mapeadas', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'list', list: { buttonText: 'Ver', sections: [{ title: 'S1', rows: [{ title: 'R1', description: 'D1', rowId: 'x' }] }] } }
    expect(fromInteractive(msg, 'corpo')).toEqual({
      kind: 'list', body: 'corpo', footer: null, buttonText: 'Ver',
      sections: [{ title: 'S1', rows: [{ title: 'R1', description: 'D1' }] }],
    })
  })

  it('carousel interativo com videoUrl (sem imageUrl) usa header de vídeo', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'carousel', carousel: { cards: [{ body: 'c1', imageUrl: '', videoUrl: 'https://x.com/v.mp4', buttons: [{ kind: 'url', label: 'Ver', url: 'https://x.com' }] }] } }
    expect(fromInteractive(msg, 'corpo')).toMatchObject({ kind: 'carousel', cards: [{ header: { kind: 'video' } }] })
  })

  it('carousel interativo com imageUrl usa header de imagem', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'carousel', carousel: { cards: [{ body: 'c1', imageUrl: 'https://x.com/a.png', buttons: [{ kind: 'reply', label: 'Ok', id: '1' }] }] } }
    expect(fromInteractive(msg, 'corpo')).toMatchObject({ cards: [{ header: { kind: 'image', url: 'https://x.com/a.png' } }] })
  })

  it('location vira PreviewLocation', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'location', location: { latitude: -8.05, longitude: -34.9, name: 'Recife' } }
    expect(fromInteractive(msg)).toEqual({ kind: 'location', latitude: -8.05, longitude: -34.9, name: 'Recife', address: undefined })
  })

  it('contact vira PreviewContact', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'contact', contact: { contacts: [{ fullName: 'Maria', phone: '5581999999999' }] } }
    expect(fromInteractive(msg)).toEqual({ kind: 'contact', contacts: [{ fullName: 'Maria', phone: '5581999999999', organization: undefined }] })
  })

  it('poll vira bolha usando a pergunta como corpo e as opções como botões', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'poll', poll: { question: 'Qual prefere?', options: [{ id: '1', text: 'A' }, { id: '2', text: 'B' }], selectableCount: 1 } }
    expect(fromInteractive(msg)).toEqual({ kind: 'bubble', header: null, body: 'Qual prefere?', footer: null, buttons: [{ kind: 'reply', label: 'A' }, { kind: 'reply', label: 'B' }] })
  })

  it('pix vira bolha com o botão pix mapeado como resposta rápida (sem visual próprio ainda)', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'pix', buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'X', keyType: 'cpf', key: '1' }] }
    expect(fromInteractive(msg, 'corpo')).toMatchObject({ buttons: [{ kind: 'reply', label: 'Pagar' }] })
  })
})

describe('fromPlainText', () => {
  it('sem mídia vira bolha sem header', () => {
    expect(fromPlainText('oi')).toEqual({ kind: 'bubble', header: null, body: 'oi', footer: null, buttons: [] })
  })

  it('mídia de imagem vira header de imagem com url', () => {
    expect(fromPlainText('oi', { url: 'https://x.com/a.png', type: 'image' })).toMatchObject({ header: { kind: 'image', url: 'https://x.com/a.png' } })
  })

  it('mídia de vídeo vira header de vídeo (sem url, placeholder)', () => {
    expect(fromPlainText('oi', { url: 'https://x.com/v.mp4', type: 'video' })).toMatchObject({ header: { kind: 'video' } })
  })

  it('mídia de documento e áudio caem no mesmo header de documento genérico', () => {
    expect(fromPlainText('oi', { url: 'x', type: 'document' })).toMatchObject({ header: { kind: 'document' } })
    expect(fromPlainText('oi', { url: 'x', type: 'audio' })).toMatchObject({ header: { kind: 'document' } })
  })
})
