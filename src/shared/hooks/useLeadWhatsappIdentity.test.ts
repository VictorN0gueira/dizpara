import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { summarizeIdentities, type LeadIdentityRow } from './useLeadWhatsappIdentity'

const row = (over: Partial<LeadIdentityRow> = {}): LeadIdentityRow => ({
  username: 'maria_usuario', superseded_at: null, last_seen_at: '2026-10-07T12:00:00.000Z', ...over,
})

describe('summarizeIdentities', () => {
  it('sem linhas (ou nulo): sem identidade e sem username', () => {
    expect(summarizeIdentities([])).toEqual({ username: null, hasIdentity: false })
    expect(summarizeIdentities(null)).toEqual({ username: null, hasIdentity: false })
    expect(summarizeIdentities(undefined)).toEqual({ username: null, hasIdentity: false })
  })

  it('uma identidade com username: devolve o username', () => {
    expect(summarizeIdentities([row()])).toEqual({ username: 'maria_usuario', hasIdentity: true })
  })

  it('identidade sem username (usuário ainda não adotou): tem identidade, mas username nulo', () => {
    expect(summarizeIdentities([row({ username: null })])).toEqual({ username: null, hasIdentity: true })
    expect(summarizeIdentities([row({ username: '   ' })])).toEqual({ username: null, hasIdentity: true })
  })

  it('vínculo substituído (troca de número) é ignorado: não conta como identidade nem mostra o username antigo', () => {
    expect(summarizeIdentities([row({ superseded_at: '2026-10-01T00:00:00.000Z' })])).toEqual({ username: null, hasIdentity: false })
  })

  it('entre os válidos, usa o username do visto mais recentemente', () => {
    const rows = [
      row({ username: 'antigo', last_seen_at: '2026-09-01T00:00:00.000Z' }),
      row({ username: 'recente', last_seen_at: '2026-10-05T00:00:00.000Z' }),
      row({ username: 'substituido', last_seen_at: '2026-10-07T00:00:00.000Z', superseded_at: '2026-10-07T01:00:00.000Z' }),
    ]
    expect(summarizeIdentities(rows)).toEqual({ username: 'recente', hasIdentity: true })
  })

  it('remove espaços nas pontas do username', () => {
    expect(summarizeIdentities([row({ username: '  maria  ' })]).username).toBe('maria')
  })
})

describe('useLeadWhatsappIdentity (regra de privacidade)', () => {
  it('a consulta NUNCA seleciona o BSUID nem o BSUID pai (só username/superseded_at/last_seen_at)', () => {
    const source = readFileSync(resolve(__dirname, 'useLeadWhatsappIdentity.ts'), 'utf-8').replace(/\r\n/g, '\n')
    const selects = [...source.matchAll(/\.select\('([^']*)'\)/g)].map(m => m[1])
    expect(selects).toEqual(['username, superseded_at, last_seen_at'])
    for (const columns of selects) {
      expect(columns).not.toMatch(/bsuid/i)
    }
  })
})
