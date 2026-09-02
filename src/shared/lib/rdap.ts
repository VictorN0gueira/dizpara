// RDAP lookup direto do navegador (rdap.registro.br tem CORS aberto).
// Chamar do frontend tem 2 vantagens:
//  1. Cada usuário usa seu IP residencial — não estoura rate limit como o
//     IP compartilhado da Supabase Edge (que vinha sendo bloqueado com 403).
//  2. Zero latência adicional de Edge Function intermediária.

const RDAP_BASE = 'https://rdap.registro.br/domain/'

const HOSTING_DOMAINS = new Set([
  'registro.br', 'nic.br',
  'hostgator.com.br', 'hostgator.com',
  'locaweb.com.br', 'locaweb.com',
  'godaddy.com',
  'hostnet.com.br',
  'uolhost.com.br',
  'kinghost.com.br',
  'hstdomains.com', 'hstdomains.com.br',
  'redehost.com.br',
  'dialhost.com.br',
  'hostmidia.com.br',
])

export interface FoundEmail {
  address: string
  role: 'administrative' | 'technical' | 'registrant' | 'abuse' | 'billing' | 'unknown'
  kind: 'owner' | 'hosting' | 'unknown'
  rank: number
}

export interface RdapLookupResult {
  supported: boolean
  domain: string
  emails: FoundEmail[]
  reason?: string
  notFound?: boolean
  /** CNPJ do titular do domínio, se o RDAP expuser (nunca CPF — dado pessoal). */
  cnpj?: string | null
}

// ─── Extração de domínio ──────────────────────────────────────────────────

export function extractDomain(input: string | null | undefined): string {
  if (!input) return ''
  let s = input.trim().toLowerCase()
  s = s.replace(/^https?:\/\//, '')
  s = s.replace(/^www\./, '')
  s = s.split('/')[0]
  s = s.split('?')[0]
  s = s.split('#')[0]
  s = s.split(':')[0]
  if (!/^[a-z0-9.-]{1,255}\.[a-z]{2,}/.test(s)) return ''
  return s
}

export function isDotBrDomain(website: string | null | undefined): boolean {
  const d = extractDomain(website)
  return !!d && d.endsWith('.br')
}

// ─── Lookup ───────────────────────────────────────────────────────────────

export async function rdapLookup(rawDomain: string, signal?: AbortSignal): Promise<RdapLookupResult> {
  const domain = extractDomain(rawDomain)
  if (!domain) return { supported: false, domain: '', emails: [], reason: 'Domínio inválido' }
  if (!domain.endsWith('.br')) {
    return { supported: false, domain, emails: [], reason: 'Apenas domínios .br são suportados' }
  }

  // Fase 27.9: `signal ?? AbortSignal.timeout(8_000)` descartava o timeout
  // inteiro sempre que um `signal` era passado (caso do useAutoEnrichLeadData)
  // — um servidor que aceita a conexão e nunca responde travava a chamada
  // indefinidamente. AbortSignal.any mantém as duas causas de cancelamento.
  let resp: Response
  try {
    resp = await fetch(`${RDAP_BASE}${encodeURIComponent(domain)}`, {
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000),
      headers: { 'Accept': 'application/rdap+json' },
    })
  } catch {
    return { supported: true, domain, emails: [], reason: 'Falha de rede' }
  }

  if (resp.status === 404) {
    return { supported: true, domain, emails: [], notFound: true, reason: 'Domínio não encontrado' }
  }
  if (resp.status === 429) {
    return { supported: true, domain, emails: [], reason: 'Limite de consultas atingido — aguarde alguns segundos' }
  }
  if (!resp.ok) {
    return { supported: true, domain, emails: [], reason: `RDAP retornou ${resp.status}` }
  }

  let rdap: unknown
  try { rdap = await resp.json() } catch { return { supported: true, domain, emails: [], reason: 'JSON inválido' } }

  return { supported: true, domain, emails: extractEmails(rdap), cnpj: extractCnpj(rdap) }
}

// ─── Extração de CNPJ (titular do domínio) ────────────────────────────────
//
// registro.br expõe o identificador do titular em `publicIds` na entidade
// com role 'registrant'. CNPJ (empresa) vem em texto pleno; CPF (pessoa
// física) vem mascarado pelo próprio RDAP por ser dado pessoal — por isso só
// lemos `type === 'cnpj'`, nunca 'cpf', mesmo que viesse sem máscara.
function extractCnpj(rdap: unknown): string | null {
  if (!rdap || typeof rdap !== 'object') return null
  const root = rdap as { entities?: unknown }
  if (!Array.isArray(root.entities)) return null
  for (const ent of root.entities) {
    if (!ent || typeof ent !== 'object') continue
    const e = ent as { roles?: string[]; publicIds?: Array<{ type?: string; identifier?: string }> }
    if (!e.roles?.includes('registrant')) continue
    const cnpjId = e.publicIds?.find(p => p.type === 'cnpj' && p.identifier)
    if (cnpjId?.identifier) return cnpjId.identifier
  }
  return null
}

// ─── Parseamento ──────────────────────────────────────────────────────────

function classifyEmailKind(emailAddr: string): 'owner' | 'hosting' | 'unknown' {
  const at = emailAddr.lastIndexOf('@')
  if (at < 0) return 'unknown'
  const emailDomain = emailAddr.slice(at + 1).toLowerCase()
  if (HOSTING_DOMAINS.has(emailDomain)) return 'hosting'
  return 'owner'
}

function roleRank(role: string): number {
  const r = role.toLowerCase()
  if (r.includes('registrant'))     return 1
  if (r.includes('administrative')) return 2
  if (r.includes('billing'))        return 3
  if (r.includes('abuse'))          return 50
  if (r.includes('technical'))      return 90
  if (r.includes('registrar'))      return 99
  return 50
}

function normalizeRole(role: string): FoundEmail['role'] {
  const r = role.toLowerCase()
  if (r.includes('registrant'))     return 'registrant'
  if (r.includes('administrative')) return 'administrative'
  if (r.includes('billing'))        return 'billing'
  if (r.includes('abuse'))          return 'abuse'
  if (r.includes('technical'))      return 'technical'
  return 'unknown'
}

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/

function emailsFromVcard(vcard: unknown): string[] {
  if (!Array.isArray(vcard)) return []
  const [, fields] = vcard as [unknown, unknown]
  if (!Array.isArray(fields)) return []
  const out: string[] = []
  for (const field of fields) {
    if (!Array.isArray(field)) continue
    const [name, , , value] = field as [string, unknown, unknown, unknown]
    if (name === 'email' && typeof value === 'string' && EMAIL_RE.test(value)) {
      out.push(value.toLowerCase())
    }
  }
  return out
}

function walkEntities(entities: unknown, parentRole: string | null, acc: FoundEmail[], seen: Set<string>): void {
  if (!Array.isArray(entities)) return
  for (const ent of entities) {
    if (!ent || typeof ent !== 'object') continue
    const e = ent as { roles?: string[]; vcardArray?: unknown; entities?: unknown }
    const roles = Array.isArray(e.roles) && e.roles.length > 0
      ? e.roles
      : (parentRole ? [parentRole] : ['unknown'])
    for (const role of roles) {
      const emails = emailsFromVcard(e.vcardArray)
      for (const addr of emails) {
        const key = `${addr}::${role}`
        if (seen.has(key)) continue
        seen.add(key)
        acc.push({
          address: addr,
          role: normalizeRole(role),
          kind: classifyEmailKind(addr),
          rank: roleRank(role),
        })
      }
    }
    walkEntities(e.entities, roles[0] ?? null, acc, seen)
  }
}

function extractEmails(rdap: unknown): FoundEmail[] {
  if (!rdap || typeof rdap !== 'object') return []
  const root = rdap as { entities?: unknown }
  const acc: FoundEmail[] = []
  walkEntities(root.entities, null, acc, new Set())
  return acc.sort((a, b) => {
    if (a.kind === 'owner' && b.kind !== 'owner') return -1
    if (a.kind !== 'owner' && b.kind === 'owner') return 1
    return a.rank - b.rank
  })
}

// ─── Auto-aplicação conservadora ──────────────────────────────────────────

/**
 * Retorna o melhor candidato pra aplicação AUTOMÁTICA, ou null se ambíguo.
 * Regras:
 *  - Pelo menos 1 email com kind='owner'
 *  - O melhor (menor rank) deve ter rank <= 2 (registrant ou administrative)
 *  - Sem empate no mesmo rank (evita escolher errado entre 2 admins distintos)
 */
export function pickAutoApply(emails: FoundEmail[]): FoundEmail | null {
  const owners = emails.filter(e => e.kind === 'owner')
  if (owners.length === 0) return null
  const best = owners[0]
  if (best.rank > 2) return null
  const tied = owners.filter(e => e.rank === best.rank && e.address !== best.address)
  if (tied.length > 0) return null
  return best
}
