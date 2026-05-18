// QA do cronograma de aquecimento (warm-up) anti-ban.
// Roda: node scripts/qa-warmup.mjs
// Logica espelhada de _shared/warmup.ts.

const SPEED_ORDER = ['lento', 'medio', 'rapido']

function getWarmupState(connectedAt) {
  if (!connectedAt) return { dayNumber: 999, isWarmup: false, maxPerDay: Infinity, maxSpeed: 'rapido' }
  const connectedMs = new Date(connectedAt).getTime()
  if (!Number.isFinite(connectedMs)) return { dayNumber: 999, isWarmup: false, maxPerDay: Infinity, maxSpeed: 'rapido' }
  const dayNumber = Math.floor((Date.now() - connectedMs) / 86_400_000) + 1
  if (dayNumber <= 2)  return { dayNumber, isWarmup: true,  maxPerDay: 40,       maxSpeed: 'lento' }
  if (dayNumber <= 6)  return { dayNumber, isWarmup: true,  maxPerDay: 100,      maxSpeed: 'medio' }
  if (dayNumber <= 14) return { dayNumber, isWarmup: true,  maxPerDay: 300,      maxSpeed: 'medio' }
  return { dayNumber, isWarmup: false, maxPerDay: Infinity, maxSpeed: 'rapido' }
}

function clampSpeed(requested, ceiling) {
  const r = SPEED_ORDER.indexOf(requested)
  const c = SPEED_ORDER.indexOf(ceiling)
  return SPEED_ORDER[Math.min(r, c)]
}

// helper: data N dias atrás
function daysAgo(n) {
  return new Date(Date.now() - n * 86_400_000 - 3600_000).toISOString() // -1h de folga
}

let pass = 0, fail = 0
function test(name, cond, detail = '') {
  if (cond) { console.log(`✅ ${name}`); pass++ }
  else { console.log(`❌ ${name}${detail ? ' — ' + detail : ''}`); fail++ }
}

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: getWarmupState — cronograma')
console.log('══════════════════════════════════════════════════════════')

const d0 = getWarmupState(daysAgo(0))
test('dia 1: isWarmup', d0.isWarmup === true)
test('dia 1: maxPerDay=40', d0.maxPerDay === 40)
test('dia 1: maxSpeed=lento', d0.maxSpeed === 'lento')
test('dia 1: dayNumber=1', d0.dayNumber === 1)

const d2 = getWarmupState(daysAgo(2))
test('dia 3: maxPerDay=100', d2.maxPerDay === 100, `recebido ${d2.maxPerDay} (day ${d2.dayNumber})`)
test('dia 3: maxSpeed=medio', d2.maxSpeed === 'medio')

const d5 = getWarmupState(daysAgo(5))
test('dia 6: maxPerDay=100', d5.maxPerDay === 100, `day ${d5.dayNumber}`)

const d8 = getWarmupState(daysAgo(8))
test('dia 9: maxPerDay=300', d8.maxPerDay === 300, `day ${d8.dayNumber}`)
test('dia 9: ainda em warmup', d8.isWarmup === true)

const d20 = getWarmupState(daysAgo(20))
test('dia 21: NÃO em warmup', d20.isWarmup === false)
test('dia 21: maxPerDay=Infinity', d20.maxPerDay === Infinity)
test('dia 21: maxSpeed=rapido', d20.maxSpeed === 'rapido')

test('connected_at null → não warmup', getWarmupState(null).isWarmup === false)
test('connected_at null → Infinity', getWarmupState(null).maxPerDay === Infinity)
test('connected_at lixo → não warmup', getWarmupState('não-é-data').isWarmup === false)

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: clampSpeed — velocidade nunca passa do teto')
console.log('══════════════════════════════════════════════════════════')

test('rapido pedido + teto lento → lento', clampSpeed('rapido', 'lento') === 'lento')
test('rapido pedido + teto medio → medio', clampSpeed('rapido', 'medio') === 'medio')
test('medio pedido + teto rapido → medio (não acelera)', clampSpeed('medio', 'rapido') === 'medio')
test('lento pedido + teto rapido → lento', clampSpeed('lento', 'rapido') === 'lento')
test('rapido pedido + teto rapido → rapido', clampSpeed('rapido', 'rapido') === 'rapido')
test('medio pedido + teto lento → lento', clampSpeed('medio', 'lento') === 'lento')

console.log('\n══════════════════════════════════════════════════════════')
console.log('  QA: cenário integrado — número novo com campanha agressiva')
console.log('══════════════════════════════════════════════════════════')

// Campanha pede: velocidade rápida, daily_limit 1000. Número tem 1 dia.
const w = getWarmupState(daysAgo(0))
const effectiveSpeed = clampSpeed('rapido', w.maxSpeed)
const effectiveDaily = Math.min(1000, w.maxPerDay)
test('número dia 1: velocidade forçada pra lento', effectiveSpeed === 'lento')
test('número dia 1: limite forçado pra 40 (não 1000)', effectiveDaily === 40)

// Número maduro: campanha agressiva passa direto
const wMature = getWarmupState(daysAgo(30))
test('número maduro: velocidade rápida liberada', clampSpeed('rapido', wMature.maxSpeed) === 'rapido')
test('número maduro: limite da campanha respeitado (1000)', Math.min(1000, wMature.maxPerDay) === 1000)

console.log('\n══════════════════════════════════════════════════════════')
console.log(`  Total: ${pass} passou / ${fail} falhou`)
console.log('══════════════════════════════════════════════════════════\n')

process.exit(fail > 0 ? 1 : 0)
