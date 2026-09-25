import { describe, it, expect } from 'vitest'
import { INTERACTIVE_KINDS_BY_PROVIDER, coerceForProvider } from '../providers'
import type { InteractiveMessage } from '../types'

// Mesma tabela de casos de supabase/functions/_shared/whatsapp/
// meta-interactive-providers.test.ts (Deno) — é isso que prova que o
// espelho não derivou.

describe('INTERACTIVE_KINDS_BY_PROVIDER', () => {
  it('evolution tem os 8 kinds, meta_official tem 6 (sem pix/poll)', () => {
    expect(INTERACTIVE_KINDS_BY_PROVIDER.evolution.length).toBe(8)
    expect(INTERACTIVE_KINDS_BY_PROVIDER.meta_official.length).toBe(6)
    expect(INTERACTIVE_KINDS_BY_PROVIDER.meta_official.includes('pix')).toBe(false)
    expect(INTERACTIVE_KINDS_BY_PROVIDER.meta_official.includes('poll')).toBe(false)
    expect(INTERACTIVE_KINDS_BY_PROVIDER.meta_official.includes('carousel')).toBe(true)
  })
})

describe('coerceForProvider', () => {
  it('kind compatível passa direto, sem aviso', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'reply', buttons: [{ kind: 'reply', label: 'Ok', id: '1' }] }
    const result = coerceForProvider(msg, 'meta_official')
    expect(result.message).toBe(msg)
    expect(result.warning).toBeUndefined()
  })

  it('kind incompatível (pix) vira null + aviso explícito, nunca some calado', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'pix', buttons: [{ kind: 'pix', label: 'Pagar', currency: 'BRL', merchantName: 'X', keyType: 'cpf', key: '1' }] }
    const result = coerceForProvider(msg, 'meta_official')
    expect(result.message).toBeNull()
    expect(typeof result.warning).toBe('string')
    expect(result.warning!.includes('Pagamento PIX')).toBe(true)
  })

  it('null de entrada devolve null sem aviso', () => {
    expect(coerceForProvider(null, 'meta_official')).toEqual({ message: null })
  })

  it('evolution aceita qualquer kind, inclusive pix/poll', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'poll', poll: { question: 'Q', options: [{ id: '1', text: 'a' }, { id: '2', text: 'b' }], selectableCount: 1 } }
    expect(coerceForProvider(msg, 'evolution').message).toBe(msg)
  })
})
