// Lógica compartilhada de RDAP do Registro.br — usada tanto pelo modo manual
// (enrich-lead-email com JWT user) quanto pelo modo automático pós-captura
// (collect-leads chama batch via service_role).

const RDAP_BASE = 'https://rdap.registro.br/domain/'
export const RDAP_USER_AGENT = 'DizPara-Leads/1.0 (+contato@dizpara.com)'

// Hostings/registrars brasileiros conhecidos — emails desses domínios NÃO são do dono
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
  rank: number  // 1 = mais provável ser do dono, 99 = menos provável
}

export interface RdapLookupResult {
  supported: boolean
  domain: string
  emails: FoundEmail[]
  reason?: string
  status?: number  // HTTP status do RDAP (404, 429, etc) pra diagnóstico
}

// ─── Extração de domínio ────────────────────────────────────────────────────

export function extractDomain(input: string): string {
  if (!input) return ''
  let s = input.trim().toLowerCase()
  s = s.replace(/^https?:\/\//, '')
  s = s.replace(/^www\./, '')
  s = s.split('/')[0]
  s = s.split('?')[0]
  s = s.split('#')[0]
  s = s.split(':')[0]
  if (!/^[a-z0-9.\-]+\.[a-z]{2,}/.test(s)) return ''
  return s
}

export function isDotBr(domain: string): boolean {
  return domain.endsWith('.br')
}

// ─── Lookup ─────────────────────────────────────────────────────────────────

export async function rdapLookup(rawDomain: string, signal?: AbortSignal): Promise<RdapLookupResult> {
  const domain = extractDomain(rawDomain)
  if (!domain) return { supported: false, domain: '', emails: [], reason: 'Domínio inválido' }
  if (!isDotBr(domain)) {
    return { supported: false, domain, emails: [], reason: 'Apenas domínios .br são suportados (Registro.br)' }
  }

  let resp: Response
  try {
    resp = await fetch(`${RDAP_BASE}${encodeURIComponent(domain)}`, {
      signal,
      headers: { 'User-Agent': RDAP_USER_AGENT, 'Accept': 'application/rdap+json' },
    })
  } catch (e) {
    console.error('[rdap] fetch error', domain, e)
    return { supported: true, domain, emails: [], reason: 'Falha de rede ao consultar Registro.br' }
  }

  if (resp.status === 404) {
    return { supported: true, domain, emails: [], reason: 'Domínio não encontrado', status: 404 }
  }
  if (resp.status === 429) {
    return { supported: true, domain, emails: [], reason: 'Limite do Registro.br atingido', status: 429 }
  }
  if (!resp.ok) {
    return { supported: true, domain, emails: [], reason: `RDAP retornou ${resp.status}`, status: resp.status }
  }

  let rdap: unknown
  try { rdap = await resp.json() } catch { return { supported: true, domain, emails: [], reason: 'JSON inválido do RDAP' } }

  return { supported: true, domain, emails: extractEmails(rdap), status: 200 }
}

// ─── Parseamento de vcardArray ──────────────────────────────────────────────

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

const EMAIL_RE = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$/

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

function walkEntities(
  entities: unknown,
  parentRole: string | null,
  acc: FoundEmail[],
  seen: Set<string>,
): void {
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

// ─── Decisão de auto-aplicação ──────────────────────────────────────────────

/**
 * Retorna o melhor candidato pra aplicação AUTOMÁTICA, ou null se ambíguo.
 * Regras conservadoras pra evitar contaminar a base:
 *  - Pelo menos 1 email com kind='owner'
 *  - O melhor (menor rank) deve ser unambiguously melhor que o resto:
 *    * Rank <= 2 (registrant ou administrative)
 *    * Não há outro 'owner' com mesmo rank que poderia gerar dúvida
 */
export function pickAutoApply(emails: FoundEmail[]): FoundEmail | null {
  const owners = emails.filter(e => e.kind === 'owner')
  if (owners.length === 0) return null
  const best = owners[0]   // já vem ordenado por rank ascendente
  if (best.rank > 2) return null
  // Se há outro owner com o MESMO rank baixo (ex: 2 administrative emails diferentes),
  // não aplicamos auto — fica pro usuário escolher
  const tied = owners.filter(e => e.rank === best.rank && e.address !== best.address)
  if (tied.length > 0) return null
  return best
}
