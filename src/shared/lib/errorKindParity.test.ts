// Trava de paridade backend <-> frontend dos `error_kind` (lição do CLAUDE.md:
// "error_kind novo no backend não propaga sozinho pro frontend" -- já aconteceu
// 2x, 6 instâncias). O backend (supabase/functions/_shared/send-errors.ts) e o
// union RecipientErrorKind (src/shared/types/database.ts) são cópias manuais;
// este teste lê os dois como TEXTO e falha se algum kind do backend faltar no
// frontend. META (recipientErrorMeta.tsx) e os Sets de retryEligibility.ts já
// são tipados com RecipientErrorKind, então o compilador cobre o resto.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(__dirname, '../../..')

function unionMembers(source: string, typeName: string): string[] {
  const start = source.indexOf(`export type ${typeName} =`)
  if (start === -1) throw new Error(`type ${typeName} não encontrado`)
  const end = source.indexOf('\n\n', start)
  const block = source.slice(start, end === -1 ? undefined : end)
  return [...block.matchAll(/\|\s*'([a-z_0-9]+)'/g)].map(m => m[1])
}

// CRLF -> LF: no Windows o checkout traz \r\n e o separador de bloco ("\n\n") não casaria.
const readSource = (relativePath: string) => readFileSync(resolve(ROOT, relativePath), 'utf-8').replace(/\r\n/g, '\n')

const backend = readSource('supabase/functions/_shared/send-errors.ts')
const frontend = readSource('src/shared/types/database.ts')

describe('paridade de error_kind (backend -> frontend)', () => {
  const frontendKinds = new Set(unionMembers(frontend, 'RecipientErrorKind'))

  it('todo WhatsAppErrorKind do backend existe em RecipientErrorKind', () => {
    const missing = unionMembers(backend, 'WhatsAppErrorKind').filter(k => !frontendKinds.has(k))
    expect(missing).toEqual([])
  })

  it('todo EmailErrorKind do backend existe em RecipientErrorKind', () => {
    const missing = unionMembers(backend, 'EmailErrorKind').filter(k => !frontendKinds.has(k))
    expect(missing).toEqual([])
  })

  it('o kind do erro 131062 (BSUID) está nos dois lados', () => {
    expect(unionMembers(backend, 'WhatsAppErrorKind')).toContain('bsuid_unsupported')
    expect(frontendKinds.has('bsuid_unsupported')).toBe(true)
  })

  it('o leitor de union enxerga uma quantidade plausível de kinds (guarda contra regex quebrada)', () => {
    expect(unionMembers(backend, 'WhatsAppErrorKind').length).toBeGreaterThan(15)
    expect(frontendKinds.size).toBeGreaterThan(30)
  })
})
