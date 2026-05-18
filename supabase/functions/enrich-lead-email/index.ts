// Enriquece um lead com email obtido via RDAP do Registro.br.
// Suporta APENAS domínios .br (registro.br não tem dados de .com, .io, etc).
//
// Fluxo:
//  1. Valida JWT do usuário e busca o profile/org_id (RLS protege o resto)
//  2. Aceita { lead_id } OU { domain } no payload
//  3. Se lead_id: busca o lead, extrai domínio do website
//  4. Se domain: usa direto (modo "preview")
//  5. Valida TLD .br
//  6. Chama RDAP, parseia vcardArray buscando emails
//  7. Classifica cada email: dono | técnico/hospedagem | registrante
//  8. NÃO grava no banco — devolve a lista pro frontend escolher

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const ANON_KEY     = Deno.env.get('SUPABASE_ANON_KEY')!

const RDAP_BASE = 'https://rdap.registro.br/domain/'
const USER_AGENT = 'DizPara-Leads/1.0 (+contato@dizpara.com)'

// Hostings/registrars conhecidos no Brasil — emails desses domínios NÃO são do dono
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

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  })
}

interface FoundEmail {
  address: string
  role: 'administrative' | 'technical' | 'registrant' | 'abuse' | 'billing' | 'unknown'
  kind: 'owner' | 'hosting' | 'unknown'
  // 1 = mais provável ser do dono, 99 = menos provável
  rank: number
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405)

  // ─── 1. Auth ─────────────────────────────────────────────────────────────
  const authHeader = req.headers.get('Authorization') ?? ''
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  if (!jwt) return json({ error: 'Não autenticado' }, 401)

  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  })
  const { data: { user }, error: uErr } = await userClient.auth.getUser()
  if (uErr || !user) return json({ error: 'Sessão inválida' }, 401)

  // ─── 2. Parse payload ────────────────────────────────────────────────────
  let body: { lead_id?: string; domain?: string }
  try { body = await req.json() } catch { return json({ error: 'JSON inválido' }, 400) }

  let domain = ''
  let leadId: string | null = null

  if (body.domain) {
    domain = extractDomain(String(body.domain))
  } else if (body.lead_id) {
    leadId = String(body.lead_id)
    // RLS garante que o usuário só lê leads da própria org
    const { data: lead, error: lErr } = await userClient
      .from('leads').select('id, website').eq('id', leadId).maybeSingle()
    if (lErr || !lead) return json({ error: 'Lead não encontrado ou sem acesso' }, 404)
    if (!lead.website) return json({ error: 'Lead não tem website cadastrado' }, 400)
    domain = extractDomain(lead.website)
  } else {
    return json({ error: 'Informe lead_id ou domain' }, 400)
  }

  if (!domain) return json({ error: 'Não foi possível extrair domínio do website' }, 400)

  // ─── 3. Validação .br ────────────────────────────────────────────────────
  if (!domain.endsWith('.br')) {
    return json({
      supported: false,
      domain,
      reason: 'Apenas domínios .br são suportados (Registro.br).',
    })
  }

  // ─── 4. Chama RDAP ───────────────────────────────────────────────────────
  let rdap: unknown
  try {
    const resp = await fetch(`${RDAP_BASE}${encodeURIComponent(domain)}`, {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'application/rdap+json',
      },
    })
    if (resp.status === 404) {
      return json({ supported: true, domain, emails: [], reason: 'Domínio não encontrado no Registro.br' })
    }
    if (resp.status === 429) {
      return json({ error: 'Limite do Registro.br atingido — tente em alguns segundos' }, 429)
    }
    if (!resp.ok) {
      return json({ error: `RDAP retornou ${resp.status}` }, 502)
    }
    rdap = await resp.json()
  } catch (e) {
    console.error('[enrich-lead-email] erro chamando RDAP:', e)
    return json({ error: 'Falha ao consultar Registro.br' }, 502)
  }

  // ─── 5. Extrai emails da estrutura vcard ─────────────────────────────────
  const emails = extractEmails(rdap)

  return json({
    supported: true,
    domain,
    lead_id: leadId,
    emails,
    notice: 'Dados públicos do Registro.br. Uso comercial sujeito aos termos do NIC.br.',
  })
})

// ─── Helpers ───────────────────────────────────────────────────────────────

function extractDomain(input: string): string {
  if (!input) return ''
  let s = input.trim().toLowerCase()
  s = s.replace(/^https?:\/\//, '')
  s = s.replace(/^www\./, '')
  s = s.split('/')[0]
  s = s.split('?')[0]
  s = s.split('#')[0]
  s = s.split(':')[0]   // remove porta
  // Algumas validações sanitárias
  if (!/^[a-z0-9.\-]+\.[a-z]{2,}/.test(s)) return ''
  return s
}

// Hosting check baseado no domínio do email
function classifyEmailKind(emailAddr: string): 'owner' | 'hosting' | 'unknown' {
  const at = emailAddr.lastIndexOf('@')
  if (at < 0) return 'unknown'
  const emailDomain = emailAddr.slice(at + 1).toLowerCase()
  if (HOSTING_DOMAINS.has(emailDomain)) return 'hosting'
  return 'owner'
}

// Mapeia role do RDAP pra rank de "provavelmente é o dono"
function roleRank(role: string): number {
  const r = role.toLowerCase()
  if (r.includes('registrant'))     return 1   // o registrante = dono mais provável
  if (r.includes('administrative')) return 2   // administrativo = também muito provável
  if (r.includes('billing'))        return 3
  if (r.includes('abuse'))          return 50
  if (r.includes('technical'))      return 90  // técnico = quase sempre o hosting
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

// Percorre o vcardArray procurando ["email", {}, "text", "addr@..."]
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

// Percorre entities recursivamente. Cada entity tem `roles` e (opcional) `vcardArray`
// + `entities` filhos. O JSON do registro.br tem ate 2 niveis de aninhamento.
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
    const roles = Array.isArray(e.roles) && e.roles.length > 0 ? e.roles : (parentRole ? [parentRole] : ['unknown'])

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
    // Recursa nas entities filhas, herdando o role do pai como fallback
    walkEntities(e.entities, roles[0] ?? null, acc, seen)
  }
}

function extractEmails(rdap: unknown): FoundEmail[] {
  if (!rdap || typeof rdap !== 'object') return []
  const root = rdap as { entities?: unknown }
  const acc: FoundEmail[] = []
  const seen = new Set<string>()
  walkEntities(root.entities, null, acc, seen)
  // Ordena: dono primeiro, hosting por último
  return acc.sort((a, b) => {
    if (a.kind === 'owner' && b.kind !== 'owner') return -1
    if (a.kind !== 'owner' && b.kind === 'owner') return 1
    return a.rank - b.rank
  })
}
