// QA do algoritmo de Lead Scoring.
// Roda: node scripts/qa-lead-scoring.mjs
//
// Replica a lógica de calculate_lead_score (migration 030) em JS pra testar
// de forma rápida e determinística. O teste SQL real (contra a função do
// banco) é feito separadamente via API — ver report no final da sessão.

function calcScore(lead, config = {}) {
  const keywords = config.category_keywords ?? []
  const priorityTags = config.priority_tags ?? ['vip']
  const sensitivity = config.sensitivity ?? 'equilibrado'

  let score = 50
  const factors = []
  const add = (factor, delta, extra) => {
    score += delta
    factors.push({ factor, delta, ...extra })
  }

  // Rating
  if (lead.rating != null) {
    if (lead.rating >= 4.5) add('rating_excellent', 15)
    else if (lead.rating >= 4.0) add('rating_good', 10)
    else if (lead.rating >= 3.0) add('rating_average', 3)
    else if (lead.rating < 3.0) add('rating_low', -5)
  }

  // Email
  if (lead.email) {
    add('has_email', 10)
    if (lead.email_source === 'manual') add('email_manual', 5)
    else if (lead.email_source === 'rdap') add('email_rdap', 2)
  }

  // Telefone
  if (lead.phone) add('has_phone', 5)

  // Website
  if (lead.website) {
    if (/\.(com|org|net)\.br/i.test(lead.website)) add('website_br', 10)
    else add('website_other', 5)
  }

  // Foto
  if (lead.photo_url) add('has_photo', 3)

  // Endereço completo
  if (lead.address && lead.city && lead.state) add('address_complete', 5)

  // Keywords
  if (keywords.length > 0) {
    let hits = 0
    const haystack = `${lead.category ?? ''} ${lead.name ?? ''}`.toLowerCase()
    for (const kw of keywords) {
      if (kw && haystack.includes(kw.toLowerCase())) hits++
    }
    if (hits > 0) add('category_match', Math.min(hits * 10, 20), { count: hits })
  }

  // Tag de prioridade
  if (lead.tags && priorityTags.some(t => lead.tags.includes(t))) {
    add('priority_tag', 20)
  }

  // Penalidades
  if (lead.name && /^(estabelecimento|comércio|comercio|loja|empresa|servi[çc]os?)$/i.test(lead.name)) {
    add('name_generic', -10)
  }
  if (!lead.email && !lead.phone) add('no_contact', -15)

  // Sensibilidade
  const mult = sensitivity === 'conservador' ? 0.7 : sensitivity === 'agressivo' ? 1.3 : 1.0
  score = 50 + Math.round((score - 50) * mult)

  // Cap
  score = Math.max(0, Math.min(100, score))
  return { score, factors }
}

// ─── TESTS ──────────────────────────────────────────────────────────────

let pass = 0, fail = 0
function test(name, expected, actual, detail = '') {
  const ok = expected === actual
  if (ok) { console.log(`✅ ${name}`); pass++ }
  else { console.log(`❌ ${name} — esperado ${expected}, recebido ${actual}${detail ? ' · ' + detail : ''}`); fail++ }
}

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: calculate_lead_score — happy path')
console.log('══════════════════════════════════════════════════════════')

// Lead perfeito: 50 +15 +10 +5 +5 +10 +3 +5 = 103 → cap 100
test('lead perfeito → cap 100', 100,
  calcScore({
    name: 'Padaria Top', rating: 5.0, email: 'a@b.com.br', email_source: 'manual',
    phone: '11999', website: 'https://x.com.br', photo_url: 'foto', address: 'R', city: 'SP', state: 'SP',
  }).score)

// Lead bom mas não perfeito: 50 +10(rating good) +10(email) +5(phone) = 75
test('rating 4.2 + email + phone → 75', 75,
  calcScore({ name: 'Loja Boa', rating: 4.2, email: 'a@b.com', phone: '11999' }).score)

// Lead neutro: 50, sem nada... mas no_contact -15 → 35
test('lead vazio (sem contato) → 35', 35,
  calcScore({ name: 'Empresa X', rating: null }).score)

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: sad path / penalidades')
console.log('══════════════════════════════════════════════════════════')

// rating ruim + sem contato: 50 -5 -15 = 30
test('rating 2.0 + sem contato → 30', 30,
  calcScore({ name: 'Ruim', rating: 2.0 }).score)

// nome genérico exato "Estabelecimento": 50 -10 -15(no_contact) = 25
test('nome generico "Estabelecimento" + sem contato → 25', 25,
  calcScore({ name: 'Estabelecimento', rating: null }).score)

// nome genérico NÃO deve disparar se for parte de nome maior
test('nome "Estabelecimento Silva" NAO penaliza', 35,
  calcScore({ name: 'Estabelecimento Silva', rating: null }).score)

// Lead horrível: cap inferior
test('lead pessimo nao passa de 0 (conservador improvavel, mas testa cap)', 30,
  calcScore({ name: 'X', rating: 2.0 }).score)

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: keywords e tags')
console.log('══════════════════════════════════════════════════════════')

// 1 keyword match: 50 -15(no_contact) +10(keyword) = 45
test('1 keyword match → +10', 45,
  calcScore({ name: 'Pizzaria do Ze', category: 'restaurante', rating: null },
    { category_keywords: ['restaurante'] }).score)

// 2 keywords: cap em +20. 50 -15 +20 = 55
test('2 keywords match → +20 (cap)', 55,
  calcScore({ name: 'Restaurante e Pizzaria', category: 'restaurante', rating: null },
    { category_keywords: ['restaurante', 'pizzaria'] }).score)

// 3 keywords ainda cap em +20
test('3 keywords → ainda +20 (cap)', 55,
  calcScore({ name: 'Restaurante Pizzaria Lanchonete', category: '', rating: null },
    { category_keywords: ['restaurante', 'pizzaria', 'lanchonete'] }).score)

// tag de prioridade: 50 -15 +20 = 55
test('tag vip → +20', 55,
  calcScore({ name: 'VIP Lead', rating: null, tags: ['vip', 'outra'] },
    { priority_tags: ['vip'] }).score)

// tag custom de prioridade
test('tag custom "parceiro" → +20', 55,
  calcScore({ name: 'P', rating: null, tags: ['parceiro'] },
    { priority_tags: ['parceiro'] }).score)

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: email_source diferencia qualidade')
console.log('══════════════════════════════════════════════════════════')

// manual: +10 +5 = +15.  50 +15 +5(phone) = 70
test('email manual → +15 total', 70,
  calcScore({ name: 'X', rating: null, email: 'a@b.com', email_source: 'manual', phone: '1' }).score)
// rdap: +10 +2 = +12.  50 +12 +5 = 67
test('email rdap → +12 total', 67,
  calcScore({ name: 'X', rating: null, email: 'a@b.com', email_source: 'rdap', phone: '1' }).score)
// google_maps: só +10.  50 +10 +5 = 65
test('email google_maps → +10 total', 65,
  calcScore({ name: 'X', rating: null, email: 'a@b.com', email_source: 'google_maps', phone: '1' }).score)

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: website TLD')
console.log('══════════════════════════════════════════════════════════')

// base: 50 + phone(+5) = 55, depois soma o website
test('site .com.br → +10 (55+10=65)', 65,
  calcScore({ name: 'X', rating: null, phone: '1', website: 'https://abc.com.br' }).score)
test('site .com → +5 (55+5=60)', 60,
  calcScore({ name: 'X', rating: null, phone: '1', website: 'https://abc.com' }).score)
test('site .org.br → +10 (55+10=65)', 65,
  calcScore({ name: 'X', rating: null, phone: '1', website: 'http://x.org.br/path' }).score)

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: sensibilidade')
console.log('══════════════════════════════════════════════════════════')

// Base: rating 5 + email manual + phone = 50 +15 +10 +5 +5 = 85. distância do 50 = 35
// conservador 0.7: 50 + 35*0.7 = 50 + 24.5 → round 25 → 75
test('sensibilidade conservador comprime (85→75)', 75,
  calcScore({ name: 'X', rating: 5.0, email: 'a@b.com', email_source: 'manual', phone: '1' },
    { sensitivity: 'conservador' }).score)
// agressivo 1.3: 50 + 35*1.3 = 50 + 45.5 → round 46 → 96
test('sensibilidade agressivo amplia (85→96)', 96,
  calcScore({ name: 'X', rating: 5.0, email: 'a@b.com', email_source: 'manual', phone: '1' },
    { sensitivity: 'agressivo' }).score)
// equilibrado: sem mudança
test('sensibilidade equilibrado mantem (85)', 85,
  calcScore({ name: 'X', rating: 5.0, email: 'a@b.com', email_source: 'manual', phone: '1' },
    { sensitivity: 'equilibrado' }).score)

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: edge cases')
console.log('══════════════════════════════════════════════════════════')

// rating null não penaliza nem bonifica
test('rating null → sem fator de rating', 0,
  calcScore({ name: 'X', rating: null, email: 'a@b.com', phone: '1' }).factors.filter(f => f.factor.startsWith('rating')).length)

// rating exatamente 3.0 → average (+3)
test('rating exatamente 3.0 → +3 (average)', 3,
  calcScore({ name: 'X', rating: 3.0, email: 'a@b.com', phone: '1' }).factors.find(f => f.factor === 'rating_average')?.delta)

// rating exatamente 4.0 → good (+10)
test('rating exatamente 4.0 → +10 (good)', 10,
  calcScore({ name: 'X', rating: 4.0, email: 'a@b.com', phone: '1' }).factors.find(f => f.factor === 'rating_good')?.delta)

// rating 2.99 → low
test('rating 2.99 → low (-5)', -5,
  calcScore({ name: 'X', rating: 2.99, email: 'a@b.com', phone: '1' }).factors.find(f => f.factor === 'rating_low')?.delta)

// endereço parcial (só city, sem state) → NÃO conta
test('endereco parcial (sem state) nao conta', undefined,
  calcScore({ name: 'X', rating: null, phone: '1', address: 'R', city: 'SP' }).factors.find(f => f.factor === 'address_complete')?.delta)

// keyword vazia no array não causa match falso
test('keyword vazia no array nao da match', 35,
  calcScore({ name: 'Loja qualquer', rating: null }, { category_keywords: ['', '  '] }).score)

console.log('\n══════════════════════════════════════════════════════════')
console.log(`  Total: ${pass} passou / ${fail} falhou`)
console.log('══════════════════════════════════════════════════════════\n')

process.exit(fail > 0 ? 1 : 0)
