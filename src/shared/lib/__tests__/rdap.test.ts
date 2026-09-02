import { describe, it, expect } from 'vitest'
import { extractDomain, isDotBrDomain, pickAutoApply } from '../rdap'
import type { FoundEmail } from '../rdap'

// ─── extractDomain ────────────────────────────────────────────────────────

describe('extractDomain', () => {
  it('retorna string vazia para null', () => {
    expect(extractDomain(null)).toBe('')
  })

  it('retorna string vazia para undefined', () => {
    expect(extractDomain(undefined)).toBe('')
  })

  it('retorna string vazia para string vazia', () => {
    expect(extractDomain('')).toBe('')
  })

  it('remove protocolo https://', () => {
    expect(extractDomain('https://exemplo.com.br')).toBe('exemplo.com.br')
  })

  it('remove protocolo http://', () => {
    expect(extractDomain('http://exemplo.com.br')).toBe('exemplo.com.br')
  })

  it('remove prefixo www.', () => {
    expect(extractDomain('www.exemplo.com.br')).toBe('exemplo.com.br')
  })

  it('remove protocolo e www juntos', () => {
    expect(extractDomain('https://www.exemplo.com.br')).toBe('exemplo.com.br')
  })

  it('remove path após a barra', () => {
    expect(extractDomain('https://exemplo.com.br/pagina')).toBe('exemplo.com.br')
  })

  it('remove query string', () => {
    expect(extractDomain('https://exemplo.com.br?q=1')).toBe('exemplo.com.br')
  })

  it('remove hash', () => {
    expect(extractDomain('https://exemplo.com.br#secao')).toBe('exemplo.com.br')
  })

  it('remove porta', () => {
    expect(extractDomain('https://exemplo.com.br:8080')).toBe('exemplo.com.br')
  })

  it('normaliza para minúsculas', () => {
    expect(extractDomain('HTTPS://EXEMPLO.COM.BR')).toBe('exemplo.com.br')
  })

  it('retorna string vazia para input que não é um domínio válido', () => {
    expect(extractDomain('nao-é-um-dominio')).toBe('')
  })

  it('extrai domínio sem protocolo', () => {
    expect(extractDomain('empresa.com.br')).toBe('empresa.com.br')
  })
})

// ─── isDotBrDomain ────────────────────────────────────────────────────────

describe('isDotBrDomain', () => {
  it('retorna false para null', () => {
    expect(isDotBrDomain(null)).toBe(false)
  })

  it('retorna false para undefined', () => {
    expect(isDotBrDomain(undefined)).toBe(false)
  })

  it('retorna true para domínio .com.br', () => {
    expect(isDotBrDomain('https://empresa.com.br')).toBe(true)
  })

  it('retorna true para domínio .org.br', () => {
    expect(isDotBrDomain('https://associacao.org.br')).toBe(true)
  })

  it('retorna true para domínio .net.br', () => {
    expect(isDotBrDomain('https://provedor.net.br')).toBe(true)
  })

  it('retorna false para domínio .com', () => {
    expect(isDotBrDomain('https://empresa.com')).toBe(false)
  })

  it('retorna false para domínio .io', () => {
    expect(isDotBrDomain('https://startup.io')).toBe(false)
  })

  it('retorna false para string vazia', () => {
    expect(isDotBrDomain('')).toBe(false)
  })
})

// ─── pickAutoApply ────────────────────────────────────────────────────────

const makeEmail = (
  address: string,
  rank: number,
  kind: FoundEmail['kind'] = 'owner',
  role: FoundEmail['role'] = 'registrant'
): FoundEmail => ({ address, role, kind, rank })

describe('pickAutoApply', () => {
  it('retorna null para lista vazia', () => {
    expect(pickAutoApply([])).toBeNull()
  })

  it('retorna null quando todos os emails são de hosting', () => {
    const emails = [makeEmail('admin@hostgator.com.br', 1, 'hosting')]
    expect(pickAutoApply(emails)).toBeNull()
  })

  it('retorna null quando melhor owner tem rank > 2', () => {
    const emails = [makeEmail('dono@empresa.com.br', 3, 'owner')]
    expect(pickAutoApply(emails)).toBeNull()
  })

  it('retorna o email quando há um único owner com rank <= 2', () => {
    const email = makeEmail('dono@empresa.com.br', 1, 'owner')
    expect(pickAutoApply([email])).toEqual(email)
  })

  it('retorna null quando há empate de rank entre dois owners com rank <= 2', () => {
    const e1 = makeEmail('admin1@empresa.com.br', 2, 'owner', 'administrative')
    const e2 = makeEmail('admin2@empresa.com.br', 2, 'owner', 'administrative')
    expect(pickAutoApply([e1, e2])).toBeNull()
  })

  it('retorna o melhor (rank 1) mesmo com outro owner de rank 2', () => {
    const registrant = makeEmail('dono@empresa.com.br', 1, 'owner', 'registrant')
    const admin = makeEmail('admin@empresa.com.br', 2, 'owner', 'administrative')
    const result = pickAutoApply([registrant, admin])
    expect(result).toEqual(registrant)
  })

  it('ignora emails de hosting ao checar empate', () => {
    const owner = makeEmail('dono@empresa.com.br', 1, 'owner', 'registrant')
    const hosting = makeEmail('noc@registro.br', 1, 'hosting', 'technical')
    const result = pickAutoApply([owner, hosting])
    expect(result).toEqual(owner)
  })
})
