/* eslint-disable */
// NÃO-DESTRUTIVO: só digita e observa o aviso — nunca dispara busca.
const { chromium } = require('playwright')
const os = require('os')
;(async () => {
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1320, height: 980 } })
  const R = []
  const check = (n, ok, x='') => R.push(`${ok?'PASS':'FAIL'} — ${n}${x?' :: '+x:''}`)
  try {
    await page.goto('http://localhost:5173/auth', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(3500)
    await page.fill('input[type="email"]', 'santoosvictor447@gmail.com')
    await page.fill('input[type="password"]', 'Thep@ss00')
    await page.click('button[type="submit"]')
    await page.waitForTimeout(6000)
    await page.goto('http://localhost:5173/leads', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(4000)
    await page.locator('button', { hasText: 'Buscar no Maps' }).first().click()
    await page.waitForTimeout(2000) // espera carregar o histórico

    // Busca REPETIDA (histórico tem "Imobiliaria"/"Recife - PE") → aviso aparece
    // mesmo com variação de acento/separador ("Recife PE" normaliza p/ "recife pe")
    await page.fill('input[name="query"]', 'Imobiliaria')
    await page.fill('input[name="location"]', 'Recife PE')
    await page.waitForTimeout(900)
    const warnRepeat = await page.locator('text=/já buscou isso/i').count() > 0
    check('Aviso aparece em busca repetida', warnRepeat)
    await page.screenshot({ path: os.tmpdir() + '/repeat-warning.png' })

    // Busca NOVA → aviso deve sumir
    await page.fill('input[name="query"]', 'floricultura')
    await page.fill('input[name="location"]', 'Garanhuns PE')
    await page.waitForTimeout(900)
    const warnFresh = await page.locator('text=/já buscou isso/i').count() > 0
    check('Aviso some em busca nova', !warnFresh)
  } catch (e) { R.push('FATAL — ' + e.message) }
  console.log('\n=== VERIFICAÇÃO: aviso de busca repetida ===')
  R.forEach(r => console.log(r))
  await browser.close()
  process.exit(0)
})()
