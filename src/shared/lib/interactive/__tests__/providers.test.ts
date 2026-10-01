import { describe, it, expect } from 'vitest'
import { INTERACTIVE_KINDS_BY_PROVIDER, coerceForProvider, getPickerKindsForProvider } from '../providers'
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

// getPickerKindsForProvider é UI-ONLY, sem espelho no backend -- diferente
// de INTERACTIVE_KINDS_BY_PROVIDER/coerceForProvider acima (que são o
// espelho de meta-interactive-providers.ts), esta função só existe aqui
// porque é uma decisão de ROLLOUT da UI (esconder location/contact do
// seletor até um spike real confirmar), não uma limitação técnica da Meta
// -- a Meta aceita os dois estruturalmente (ver meta-interactive-build.ts/
// meta.ts), só nunca foram testados ao vivo.
describe('getPickerKindsForProvider', () => {
  it('evolution mostra os 8 tipos (igual INTERACTIVE_KINDS_BY_PROVIDER)', () => {
    expect(getPickerKindsForProvider('evolution').length).toBe(8)
  })

  it('meta_official mostra só reply/list/cta/carousel (4 tipos) -- confirmados ao vivo nos spikes F1-F5', () => {
    const kinds = getPickerKindsForProvider('meta_official')
    expect(kinds.sort()).toEqual(['carousel', 'cta', 'list', 'reply'].sort())
  })

  it('meta_official nunca inclui pix/poll (genuinamente impossíveis) nem location/contact (nunca testados ao vivo)', () => {
    const kinds = getPickerKindsForProvider('meta_official')
    expect(kinds.includes('pix')).toBe(false)
    expect(kinds.includes('poll')).toBe(false)
    expect(kinds.includes('location')).toBe(false)
    expect(kinds.includes('contact')).toBe(false)
  })
})
