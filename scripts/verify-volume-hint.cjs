/* eslint-disable */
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

    // Abre o modal de busca
    await page.locator('button', { hasText: 'Buscar no Maps' }).first().click()
    await page.waitForTimeout(1500)

    // Rótulo novo
    check('Rótulo "Buscar até" presente', await page.locator('text=Buscar até').count() > 0)

    // Busca ESTREITA: 1 nicho + 1 cidade + 100 → dica deve aparecer
    await page.fill('input[name="query"]', 'imobiliárias')
    await page.fill('input[name="location"]', 'Recife PE')
    await page.locator('button', { hasText: /^100$/ }).first().click()
    await page.waitForTimeout(800)
    const hintNarrow = await page.locator('text=/vários nichos ou cidades/i').count() > 0
    check('Dica aparece em busca estreita + 100', hintNarrow)
    await page.screenshot({ path: os.tmpdir() + '/hint-narrow.png' })

    // Busca AMPLA: vários nichos → dica deve sumir
    await page.fill('input[name="query"]', 'imobiliárias, construtoras')
    await page.waitForTimeout(800)
    const hintWide = await page.locator('text=/vários nichos ou cidades/i').count() > 0
    check('Dica some em busca ampla (vários nichos)', !hintWide)

    // Volta a estreito mas com 50 → dica não aparece (só 100+)
    await page.fill('input[name="query"]', 'imobiliárias')
    await page.locator('button', { hasText: /^50$/ }).first().click()
    await page.waitForTimeout(700)
    const hint50 = await page.locator('text=/vários nichos ou cidades/i').count() > 0
    check('Dica não aparece com 50', !hint50)
  } catch (e) { R.push('FATAL — ' + e.message) }
  console.log('\n=== VERIFICAÇÃO: aviso de volume ===')
  R.forEach(r => console.log(r))
  await browser.close()
  process.exit(0)
})()
