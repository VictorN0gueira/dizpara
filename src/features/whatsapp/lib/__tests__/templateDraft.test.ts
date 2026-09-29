import { describe, it, expect } from 'vitest'
import { emptyDraft, templateDraftReducer } from '../templateDraft'

describe('templateDraftReducer', () => {
  it('setHeaderFormat TEXT cria header de texto vazio', () => {
    const s = templateDraftReducer(emptyDraft(), { type: 'setHeaderFormat', format: 'TEXT' })
    expect(s.draft.header).toEqual({ format: 'TEXT', text: '', hasVariable: false })
  })

  it('setHeaderFormat null remove header e limpa media_assets', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setHeaderFormat', format: 'IMAGE' })
    s = templateDraftReducer(s, { type: 'setHeaderMedia', path: 'org1/h.png', previewUrl: 'https://x/h.png' })
    s = templateDraftReducer(s, { type: 'setHeaderFormat', format: null })
    expect(s.draft.header).toBeNull()
    expect(s.mediaAssets.header).toBeUndefined()
  })

  it('setHeaderMedia grava path/previewUrl e zera exampleHandle (precisa reenviar pra Meta)', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setHeaderFormat', format: 'IMAGE' })
    s = templateDraftReducer(s, { type: 'setHeaderMedia', path: 'org1/h.png', previewUrl: 'https://x/h.png' })
    expect(s.mediaAssets).toEqual({ header: 'org1/h.png', headerPreviewUrl: 'https://x/h.png' })
    expect(s.draft.header).toEqual({ format: 'IMAGE', exampleHandle: undefined })
  })

  it('setBody atualiza o corpo', () => {
    const s = templateDraftReducer(emptyDraft(), { type: 'setBody', text: 'Olá {{1}}' })
    expect(s.draft.body).toBe('Olá {{1}}')
  })

  it('addButton/updateButton/removeButton', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'addButton', button: { kind: 'QUICK_REPLY', text: 'Ok' } })
    expect(s.draft.buttons).toHaveLength(1)
    s = templateDraftReducer(s, { type: 'updateButton', index: 0, button: { kind: 'QUICK_REPLY', text: 'Confirmar' } })
    expect(s.draft.buttons[0]).toEqual({ kind: 'QUICK_REPLY', text: 'Confirmar' })
    s = templateDraftReducer(s, { type: 'removeButton', index: 0 })
    expect(s.draft.buttons).toHaveLength(0)
  })

  it('setIsCarousel true cria 2 cards vazios e limpa buttons; false zera cards', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'addButton', button: { kind: 'QUICK_REPLY', text: 'Ok' } })
    s = templateDraftReducer(s, { type: 'setIsCarousel', value: true })
    expect(s.draft.isCarousel).toBe(true)
    expect(s.draft.cards).toHaveLength(2)
    expect(s.draft.buttons).toHaveLength(0)
    expect(s.mediaAssets.cards).toEqual([undefined, undefined])
    s = templateDraftReducer(s, { type: 'setIsCarousel', value: false })
    expect(s.draft.isCarousel).toBe(false)
    expect(s.draft.cards).toHaveLength(0)
  })

  it('addCard respeita o teto de 10; removeCard respeita o mínimo de 2', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setIsCarousel', value: true })
    for (let i = 0; i < 10; i++) s = templateDraftReducer(s, { type: 'addCard' })
    expect(s.draft.cards.length).toBe(10) // 2 iniciais + 10 tentativas, travado em 10
    const beyond = templateDraftReducer(s, { type: 'addCard' })
    expect(beyond.draft.cards.length).toBe(10)

    let s2 = templateDraftReducer(emptyDraft(), { type: 'setIsCarousel', value: true })
    s2 = templateDraftReducer(s2, { type: 'removeCard', index: 0 })
    expect(s2.draft.cards.length).toBe(2) // não desce de 2
  })

  it('setCardMedia grava path/previewUrl do card certo e zera o exampleHandle dele', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setIsCarousel', value: true })
    s = templateDraftReducer(s, { type: 'updateCard', index: 0, card: { header: { format: 'IMAGE' }, body: 'c1', buttons: [] } })
    s = templateDraftReducer(s, { type: 'setCardMedia', index: 0, path: 'org1/c0.png', previewUrl: 'https://x/c0.png' })
    expect(s.mediaAssets.cards?.[0]).toBe('org1/c0.png')
    expect(s.draft.cards[0].header).toEqual({ format: 'IMAGE', exampleHandle: undefined })
  })

  it('load substitui o estado inteiro (usado ao abrir o modal com um template existente)', () => {
    const loaded = { draft: { ...emptyDraft().draft, body: 'já existente' }, mediaAssets: { header: 'org1/x.png' } }
    const s = templateDraftReducer(emptyDraft(), { type: 'load', state: loaded })
    expect(s).toEqual(loaded)
  })

  it('addCarouselButton adiciona o mesmo tipo de botao em TODOS os cards', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setIsCarousel', value: true })
    s = templateDraftReducer(s, { type: 'addCarouselButton', button: { kind: 'QUICK_REPLY', text: 'Quero esta' } })
    expect(s.draft.cards[0].buttons).toEqual([{ kind: 'QUICK_REPLY', text: 'Quero esta' }])
    expect(s.draft.cards[1].buttons).toEqual([{ kind: 'QUICK_REPLY', text: 'Quero esta' }])
  })

  it('removeCarouselButton remove o slot de TODOS os cards', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setIsCarousel', value: true })
    s = templateDraftReducer(s, { type: 'addCarouselButton', button: { kind: 'QUICK_REPLY', text: 'A' } })
    s = templateDraftReducer(s, { type: 'addCarouselButton', button: { kind: 'URL', text: 'B', url: 'https://', hasVariable: false } })
    s = templateDraftReducer(s, { type: 'removeCarouselButton', index: 0 })
    expect(s.draft.cards[0].buttons).toEqual([{ kind: 'URL', text: 'B', url: 'https://', hasVariable: false }])
    expect(s.draft.cards[1].buttons).toEqual([{ kind: 'URL', text: 'B', url: 'https://', hasVariable: false }])
  })

  it('addCarouselButton respeita o teto de 2 botoes por card (limite da Meta)', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setIsCarousel', value: true })
    s = templateDraftReducer(s, { type: 'addCarouselButton', button: { kind: 'QUICK_REPLY', text: 'A' } })
    s = templateDraftReducer(s, { type: 'addCarouselButton', button: { kind: 'URL', text: 'B', url: 'https://', hasVariable: false } })
    const beyond = templateDraftReducer(s, { type: 'addCarouselButton', button: { kind: 'PHONE_NUMBER', text: 'C', phoneNumber: '' } })
    expect(beyond.draft.cards[0].buttons).toHaveLength(2)
  })

  it('updateCard continua editando texto/url individual de um card sem afetar os outros', () => {
    let s = templateDraftReducer(emptyDraft(), { type: 'setIsCarousel', value: true })
    s = templateDraftReducer(s, { type: 'addCarouselButton', button: { kind: 'URL', text: 'Ver', url: 'https://', hasVariable: false } })
    s = templateDraftReducer(s, { type: 'updateCard', index: 0, card: { ...s.draft.cards[0], buttons: [{ kind: 'URL', text: 'Ver', url: 'https://produto1.com', hasVariable: false }] } })
    expect(s.draft.cards[0].buttons[0]).toEqual({ kind: 'URL', text: 'Ver', url: 'https://produto1.com', hasVariable: false })
    expect(s.draft.cards[1].buttons[0]).toEqual({ kind: 'URL', text: 'Ver', url: 'https://', hasVariable: false })
  })
})
