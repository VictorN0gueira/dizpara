import { describe, it, expect } from 'vitest'
import { normalizeForPersist, parseStoredInteractive } from '../normalize'
import type { InteractiveMessage } from '../types'

describe('normalizeForPersist', () => {
  it('remove slots órfãos de outros tipos', () => {
    const dirty = {
      v: 1, kind: 'reply',
      buttons: [{ kind: 'reply', label: 'A', id: 'a' }],
      // slots órfãos de quando o usuário passou por outros tipos no composer:
      list: { buttonText: 'X', sections: [] },
      poll: { question: 'Y', options: [], selectableCount: 1 },
    } as unknown as InteractiveMessage
    const clean = normalizeForPersist(dirty)
    expect(clean?.list).toBeUndefined()
    expect(clean?.poll).toBeUndefined()
    expect(clean?.buttons).toEqual(dirty.buttons)
  })

  it('null passa através como null', () => {
    expect(normalizeForPersist(null)).toBeNull()
  })

  it('preserva title/footer/fallbackText quando presentes, omite quando ausentes', () => {
    const msg: InteractiveMessage = { v: 1, kind: 'reply', title: 'T', buttons: [] }
    const clean = normalizeForPersist(msg)
    expect(clean?.title).toBe('T')
    expect(clean).not.toHaveProperty('footer')
  })
})

describe('parseStoredInteractive', () => {
  it('variante legada {body} (sem interactive) vira null', () => {
    expect(parseStoredInteractive({ body: 'texto antigo' })).toBeNull()
  })

  it('kind desconhecido vindo do banco degrada pra null (forward-compat)', () => {
    expect(parseStoredInteractive({ v: 1, kind: 'tipo_do_futuro' })).toBeNull()
  })

  it('versão desconhecida degrada pra null', () => {
    expect(parseStoredInteractive({ v: 2, kind: 'reply' })).toBeNull()
  })

  it('null e undefined viram null', () => {
    expect(parseStoredInteractive(null)).toBeNull()
    expect(parseStoredInteractive(undefined)).toBeNull()
  })

  it('valor válido passa através', () => {
    const msg = { v: 1, kind: 'reply', buttons: [{ kind: 'reply', label: 'A', id: 'a' }] }
    expect(parseStoredInteractive(msg)).toEqual(msg)
  })
})
