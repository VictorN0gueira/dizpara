// src/features/campaigns/components/preview/__tests__/formatWhatsAppText.test.ts
import { describe, it, expect } from 'vitest'
import { tokenizeWhatsAppText } from '../formatWhatsAppText'

describe('tokenizeWhatsAppText', () => {
  it('texto sem formatação vira um único token de texto', () => {
    expect(tokenizeWhatsAppText('Olá mundo')).toEqual([{ type: 'text', text: 'Olá mundo' }])
  })
  it('negrito com *asterisco simples*', () => {
    expect(tokenizeWhatsAppText('Isso é *importante* agora')).toEqual([
      { type: 'text', text: 'Isso é ' }, { type: 'bold', text: 'importante' }, { type: 'text', text: ' agora' },
    ])
  })
  it('itálico com _underscore_', () => {
    expect(tokenizeWhatsAppText('_aviso_')).toEqual([{ type: 'italic', text: 'aviso' }])
  })
  it('tachado com ~til~', () => {
    expect(tokenizeWhatsAppText('~antigo~')).toEqual([{ type: 'strike', text: 'antigo' }])
  })
  it('monoespaçado com crase tripla', () => {
    expect(tokenizeWhatsAppText('```codigo```')).toEqual([{ type: 'mono', text: 'codigo' }])
  })
  it('combina múltiplos marcadores na mesma string', () => {
    expect(tokenizeWhatsAppText('*bold* e _italic_ e ~strike~')).toEqual([
      { type: 'bold', text: 'bold' }, { type: 'text', text: ' e ' },
      { type: 'italic', text: 'italic' }, { type: 'text', text: ' e ' },
      { type: 'strike', text: 'strike' },
    ])
  })
  it('asterisco sem par de fechamento é tratado como texto literal', () => {
    expect(tokenizeWhatsAppText('preço: R$ 10 * 2')).toEqual([{ type: 'text', text: 'preço: R$ 10 * 2' }])
  })
  it('string vazia devolve array vazio', () => {
    expect(tokenizeWhatsAppText('')).toEqual([])
  })
  it('marcador que não fecha na mesma linha (quebra de linha no meio) não é interpretado', () => {
    expect(tokenizeWhatsAppText('*linha1\nlinha2*')).toEqual([{ type: 'text', text: '*linha1\nlinha2*' }])
  })
  it('chamando 2x seguidas na mesma string dá o mesmo resultado (lastIndex resetado corretamente)', () => {
    const a = tokenizeWhatsAppText('*x*')
    const b = tokenizeWhatsAppText('*x*')
    expect(a).toEqual(b)
  })
})
