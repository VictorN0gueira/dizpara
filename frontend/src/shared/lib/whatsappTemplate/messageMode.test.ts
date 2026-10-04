import { describe, it, expect } from 'vitest'
import { resolveMessageMode } from './messageMode'

// Mesma tabela de casos de supabase/functions/_shared/whatsapp/message-mode.test.ts
// (Deno) -- é isso que prova que o espelho não derivou.

describe('resolveMessageMode', () => {
  it('explicito template -> template', () => {
    expect(resolveMessageMode('template', true)).toBe('template')
  })

  it('explicito free -> free', () => {
    expect(resolveMessageMode('free', false)).toBe('free')
  })

  it('explicito combined -> combined', () => {
    expect(resolveMessageMode('combined', true)).toBe('combined')
  })

  it('null com template vinculado -> template (legado inferido)', () => {
    expect(resolveMessageMode(null, true)).toBe('template')
  })

  it('null sem template vinculado -> free (legado inferido)', () => {
    expect(resolveMessageMode(null, false)).toBe('free')
  })
})
