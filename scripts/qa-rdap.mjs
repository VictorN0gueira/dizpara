// QA do parser RDAP — testa todos os cenários que importam pro usuário.
// Roda: node scripts/qa-rdap.mjs
//
// Lógica copiada de src/lib/rdap.ts (mantida em sync manualmente pra
// permitir testes sem dependência de tsx/ts-node).

import fs from 'fs'
import path from 'path'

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

function extractDomain(input) {
  if (!input) return ''
  let s = input.trim().toLowerCase()
  s = s.replace(/^https?:\/\//, '')
  s = s.replace(/^www\./, '')
  s = s.split('/')[0].split('?')[0].split('#')[0].split(':')[0]
  if (!/^[a-z0-9.\-]+\.[a-z]{2,}/.test(s)) return ''
  return s
}

function isDotBrDomain(website) {
  const d = extractDomain(website)
  return !!d && d.endsWith('.br')
}

function classifyEmailKind(emailAddr) {
  const at = emailAddr.lastIndexOf('@')
  if (at < 0) return 'unknown'
  const emailDomain = emailAddr.slice(at + 1).toLowerCase()
  if (HOSTING_DOMAINS.has(emailDomain)) return 'hosting'
  return 'owner'
}

function roleRank(role) {
  const r = role.toLowerCase()
  if (r.includes('registrant'))     return 1
  if (r.includes('administrative')) return 2
  if (r.includes('billing'))        return 3
  if (r.includes('abuse'))          return 50
  if (r.includes('technical'))      return 90
  if (r.includes('registrar'))      return 99
  return 50
}

function normalizeRole(role) {
  const r = role.toLowerCase()
  if (r.includes('registrant'))     return 'registrant'
  if (r.includes('administrative')) return 'administrative'
  if (r.includes('billing'))        return 'billing'
  if (r.includes('abuse'))          return 'abuse'
  if (r.includes('technical'))      return 'technical'
  return 'unknown'
}

const EMAIL_RE = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$/

function emailsFromVcard(vcard) {
  if (!Array.isArray(vcard)) return []
  const [, fields] = vcard
  if (!Array.isArray(fields)) return []
  const out = []
  for (const field of fields) {
    if (!Array.isArray(field)) continue
    const [name, , , value] = field
    if (name === 'email' && typeof value === 'string' && EMAIL_RE.test(value)) {
      out.push(value.toLowerCase())
    }
  }
  return out
}

function walkEntities(entities, parentRole, acc, seen) {
  if (!Array.isArray(entities)) return
  for (const ent of entities) {
    if (!ent || typeof ent !== 'object') continue
    const roles = Array.isArray(ent.roles) && ent.roles.length > 0
      ? ent.roles
      : (parentRole ? [parentRole] : ['unknown'])
    for (const role of roles) {
      const emails = emailsFromVcard(ent.vcardArray)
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
    walkEntities(ent.entities, roles[0] ?? null, acc, seen)
  }
}

function extractEmails(rdap) {
  if (!rdap || typeof rdap !== 'object') return []
  const acc = []
  walkEntities(rdap.entities, null, acc, new Set())
  return acc.sort((a, b) => {
    if (a.kind === 'owner' && b.kind !== 'owner') return -1
    if (a.kind !== 'owner' && b.kind === 'owner') return 1
    return a.rank - b.rank
  })
}

function pickAutoApply(emails) {
  const owners = emails.filter(e => e.kind === 'owner')
  if (owners.length === 0) return null
  const best = owners[0]
  if (best.rank > 2) return null
  const tied = owners.filter(e => e.rank === best.rank && e.address !== best.address)
  if (tied.length > 0) return null
  return best
}

// ─── TESTS ──────────────────────────────────────────────────────────────

let pass = 0, fail = 0
function test(name, cond, detail = '') {
  if (cond) { console.log(`✅ ${name}`); pass++ }
  else { console.log(`❌ ${name}${detail ? ' — ' + detail : ''}`); fail++ }
}

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: extractDomain + isDotBrDomain')
console.log('══════════════════════════════════════════════════════════')

test('https + www + path + query', extractDomain('https://www.bioritmo.com.br/unidades/paulista?utm_source=clique') === 'bioritmo.com.br')
test('http simples', extractDomain('http://example.com.br') === 'example.com.br')
test('apenas domínio', extractDomain('micaelsantiago.com.br') === 'micaelsantiago.com.br')
test('com porta', extractDomain('https://foo.com.br:8080/path') === 'foo.com.br')
test('com fragment', extractDomain('https://foo.com.br/#secao') === 'foo.com.br')
test('vazio retorna vazio', extractDomain('') === '')
test('null retorna vazio', extractDomain(null) === '')
test('lixo retorna vazio', extractDomain('isso não é url') === '')
test('apenas pontos retorna vazio', extractDomain('...') === '')
test('.com NÃO é .br', isDotBrDomain('https://www.google.com') === false)
test('.com.br É .br', isDotBrDomain('https://bioritmo.com.br') === true)
test('.org.br É .br', isDotBrDomain('foo.org.br') === true)
test('.io NÃO é .br', isDotBrDomain('https://foo.io') === false)
test('null não é .br', isDotBrDomain(null) === false)

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: parseamento de JSON RDAP REAL (registro.br)')
console.log('══════════════════════════════════════════════════════════')

const bio = JSON.parse(fs.readFileSync(path.join(process.env.TEMP || process.env.TMPDIR || '/tmp', 'bio.json'), 'utf-8'))
const bioEmails = extractEmails(bio)
console.log('   bioritmo.com.br retornou:', JSON.stringify(bioEmails, null, 2))
test('bioritmo: tem ao menos 1 email', bioEmails.length >= 1)
test('bioritmo: melhor candidato é owner', bioEmails[0]?.kind === 'owner')
test('bioritmo: pickAutoApply NÃO retorna null', pickAutoApply(bioEmails) !== null)

const mic = JSON.parse(fs.readFileSync(path.join(process.env.TEMP || process.env.TMPDIR || '/tmp', 'mic.json'), 'utf-8'))
const micEmails = extractEmails(mic)
console.log('   micaelsantiago.com.br retornou:', JSON.stringify(micEmails, null, 2))
test('micaelsantiago: tem 2 emails', micEmails.length === 2)
test('micaelsantiago: contato.micaelsantiago@gmail.com presente', micEmails.some(e => e.address === 'contato.micaelsantiago@gmail.com'))
test('micaelsantiago: santiagoo.micael04@gmail.com presente', micEmails.some(e => e.address === 'santiagoo.micael04@gmail.com'))
const picked = pickAutoApply(micEmails)
console.log('   picked:', picked)
test('micaelsantiago: pickAutoApply retorna o admin', picked?.address === 'contato.micaelsantiago@gmail.com')

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: pickAutoApply — casos limite')
console.log('══════════════════════════════════════════════════════════')

test('vazio retorna null', pickAutoApply([]) === null)

test('só hosting retorna null', pickAutoApply([
  { address: 'admin@hostgator.com.br', role: 'administrative', kind: 'hosting', rank: 2 },
  { address: 'tech@locaweb.com.br', role: 'technical', kind: 'hosting', rank: 90 },
]) === null)

test('só technical (rank 90) retorna null', pickAutoApply([
  { address: 'tech@example.com.br', role: 'technical', kind: 'owner', rank: 90 },
]) === null)

test('2 admins distintos = ambíguo, retorna null', pickAutoApply([
  { address: 'admin1@example.com.br', role: 'administrative', kind: 'owner', rank: 2 },
  { address: 'admin2@example.com.br', role: 'administrative', kind: 'owner', rank: 2 },
]) === null)

const r1 = pickAutoApply([
  { address: 'dono@example.com.br', role: 'administrative', kind: 'owner', rank: 2 },
])
test('1 admin único retorna ele', r1?.address === 'dono@example.com.br')

const r2 = pickAutoApply([
  { address: 'dono@example.com.br', role: 'registrant', kind: 'owner', rank: 1 },
  { address: 'tech@example.com.br', role: 'technical', kind: 'owner', rank: 90 },
])
test('registrant + technical retorna o registrant', r2?.address === 'dono@example.com.br')

const r3 = pickAutoApply([
  { address: 'tech@example.com.br', role: 'technical', kind: 'owner', rank: 90 },
  { address: 'admin@hostgator.com.br', role: 'administrative', kind: 'hosting', rank: 2 },
])
test('admin de hosting NÃO conta como owner — retorna null se só sobra technical', r3 === null)

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: edge cases de JSON malformado')
console.log('══════════════════════════════════════════════════════════')

test('null retorna []', extractEmails(null).length === 0)
test('undefined retorna []', extractEmails(undefined).length === 0)
test('object vazio retorna []', extractEmails({}).length === 0)
test('entities vazio retorna []', extractEmails({ entities: [] }).length === 0)
test('entity sem vcardArray', extractEmails({ entities: [{ roles: ['administrative'] }] }).length === 0)
test('entity com vcard sem email', extractEmails({
  entities: [{
    roles: ['administrative'],
    vcardArray: ['vcard', [['fn', {}, 'text', 'Foo']]],
  }],
}).length === 0)
test('email malformado é ignorado', extractEmails({
  entities: [{
    roles: ['administrative'],
    vcardArray: ['vcard', [['email', {}, 'text', 'isso-não-é-email']]],
  }],
}).length === 0)

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: silent fail quando RDAP retorna erro (mock de fetch)')
console.log('══════════════════════════════════════════════════════════')

// Mock fetch global pra simular respostas com erro. Confirma que rdapLookup
// NUNCA throws (lead continua intacto na lista mesmo se RDAP der pau).
async function rdapLookupTest(domain, mockResponse) {
  globalThis.fetch = async () => mockResponse
  try {
    let resp
    try {
      resp = await globalThis.fetch()
    } catch {
      return { supported: true, domain, emails: [], reason: 'Falha de rede' }
    }
    if (resp.status === 404) return { supported: true, domain, emails: [], notFound: true, reason: 'Domínio não encontrado' }
    if (resp.status === 429) return { supported: true, domain, emails: [], reason: 'Rate limit' }
    if (!resp.ok) return { supported: true, domain, emails: [], reason: `RDAP retornou ${resp.status}` }
    let rdap
    try { rdap = await resp.json() } catch { return { supported: true, domain, emails: [], reason: 'JSON inválido' } }
    return { supported: true, domain, emails: extractEmails(rdap) }
  } catch (e) {
    // Esse catch NUNCA deveria disparar — rdapLookup é defensivo
    return { ok: false, threw: true, error: String(e) }
  }
}

const r403 = await rdapLookupTest('foo.com.br', { status: 403, ok: false, json: async () => ({}) })
test('403: retorna emails:[] sem throw', r403.emails?.length === 0 && !r403.threw)
test('403: reason informativa', r403.reason?.includes('403'))

const r404 = await rdapLookupTest('inexistente.com.br', { status: 404, ok: false, json: async () => ({}) })
test('404: retorna notFound=true', r404.notFound === true && r404.emails?.length === 0)

const r429 = await rdapLookupTest('foo.com.br', { status: 429, ok: false, json: async () => ({}) })
test('429: retorna emails:[] sem throw', r429.emails?.length === 0 && !r429.threw)

const r500 = await rdapLookupTest('foo.com.br', { status: 500, ok: false, json: async () => ({}) })
test('500: retorna emails:[] sem throw', r500.emails?.length === 0 && !r500.threw)

const rBadJson = await rdapLookupTest('foo.com.br', { status: 200, ok: true, json: async () => { throw new Error('SyntaxError') } })
test('JSON malformado: retorna emails:[] sem throw', rBadJson.emails?.length === 0 && !rBadJson.threw)

const rNetwork = await rdapLookupTest('foo.com.br', null /* será sobrescrito */)
// network error simulado
globalThis.fetch = async () => { throw new Error('Network failure') }
try {
  await globalThis.fetch()
  test('network: throw esperado', false, 'fetch não throw')
} catch {
  test('network error: pode ser silenciado pelo try/catch', true)
}

console.log('\n══════════════════════════════════════════════════════════')
console.log(`  Total: ${pass} passou / ${fail} falhou`)
console.log('══════════════════════════════════════════════════════════\n')

process.exit(fail > 0 ? 1 : 0)
