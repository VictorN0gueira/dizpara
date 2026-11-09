import { beforeEach, describe, expect, it, vi } from 'vitest'

// Importação de leads (CSV e Google Sheets). O que está em jogo aqui é o `website`: a migration 633 recusa no banco tudo que não começa
// com http(s)://, e o domínio da deduplicação tem de sair do MESMO valor que vai ao banco (achado da revisão de código de 2026-11-09:
// com o valor cru, `www.loja.com.br` dava o domínio `www.loja.com.br` no cliente e `loja.com.br` no SQL, e a reimportação duplicava o lead).

const sb = vi.hoisted(() => {
  const select = vi.fn()
  const upsert = vi.fn(() => ({ select }))
  const insert = vi.fn()
  return { rpc: vi.fn(), select, upsert, insert, from: vi.fn(() => ({ upsert, insert })) }
})

vi.mock('@/shared/lib/supabase', () => ({ supabase: { rpc: sb.rpc, from: sb.from } }))

import { importLeadsBatch } from './importLeadsBatch'
import type { CsvRow } from './csvParsing'

function row(over: Partial<CsvRow> = {}): CsvRow {
  return { name: 'Loja Teste', email: '', phone: '', category: '', address: '', city: '', state: '', website: '', rating: '', status: '', tags: '', ...over }
}

function enviado(): Array<Record<string, unknown>> {
  return (sb.upsert.mock.calls[0] as unknown as [Array<Record<string, unknown>>])[0]
}

beforeEach(() => {
  sb.rpc.mockReset().mockResolvedValue({ data: [] })
  sb.select.mockReset().mockResolvedValue({ data: [{ id: 'novo' }], error: null })
  sb.insert.mockReset()
  sb.upsert.mockClear()
  sb.from.mockClear()
})

describe('importLeadsBatch: website', () => {
  it('site sem esquema: o domínio da dedupe sai do valor normalizado e o que vai ao banco ganha https://', async () => {
    await importLeadsBatch([row({ website: 'www.loja.com.br' })], 'org-1')

    // o SQL guarda `https://www.loja.com.br` e tira `^https?://(www\.)?`: o cliente tem de perguntar por `loja.com.br`, nunca por `www.loja.com.br`
    expect(sb.rpc).toHaveBeenCalledWith('find_existing_duplicate_keys', { p_phones: [], p_domains: ['loja.com.br'] })
    expect(enviado()[0].website).toBe('https://www.loja.com.br')
  })

  it('reimportação: o domínio que o SQL devolve como já existente barra a linha, sem enviar nada ao banco', async () => {
    sb.rpc.mockResolvedValue({ data: [{ phone_digits: '', domain: 'loja.com.br' }] })

    const resultado = await importLeadsBatch([row({ website: 'www.loja.com.br' })], 'org-1')

    expect(resultado).toEqual({ inserted: 0, skipped: 1 })
    expect(sb.upsert).not.toHaveBeenCalled()
  })

  it('esquema perigoso, credenciais e texto que não parece endereço viram website null e não entram na dedupe', async () => {
    const lixo = ['javascript:alert(1)', 'n/a', '-', '0', 'https://user:pw@loja.com.br', 'data:text/html,x']
    await importLeadsBatch(lixo.map((website, i) => row({ website, name: `Lead ${i}`, phone: `1199999000${i}` })), 'org-1')

    expect(enviado().map((r) => r.website)).toEqual(lixo.map(() => null))
    // nenhum domínio foi perguntado ao SQL (só os telefones)
    const [, args] = sb.rpc.mock.calls[0] as unknown as [string, { p_domains: string[] }]
    expect(args.p_domains).toEqual([])
  })

  it('site vazio vira null e http(s) válido segue como veio (só cortando as pontas)', async () => {
    await importLeadsBatch([row({ website: '' }), row({ website: '  https://loja.com.br/contato  ', name: 'B' }), row({ website: 'HTTP://Outra.com', name: 'C' })], 'org-1')

    expect(enviado().map((r) => r.website)).toEqual([null, 'https://loja.com.br/contato', 'HTTP://Outra.com'])
  })
})
