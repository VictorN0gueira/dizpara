/* eslint-disable */
// E2E REAL: dirige a tela de busca como um usuário e confirma que a expansão
// automática (geo + variações de nicho) entrega bem mais que ~50.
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
    await page.waitForTimeout(1500)

    // Capital NOVA p/ a org (sem dedup): restaurante em Salvador (tem variações de nicho)
    await page.fill('input[name="query"]', 'restaurante')
    await page.fill('input[name="location"]', 'Salvador BA')
    await page.locator('button', { hasText: /^100$/ }).first().click()
    await page.waitForTimeout(500)

    // Dispara a busca (botão do rodapé, vinculado ao form)
    await page.locator('button[form="lead-search-form"]').first().click()

    // Espera a busca terminar (várias consultas + paginação): até 150s
    await page.waitForSelector('text=/leads adicionados|Todos já cadastrados/i', { timeout: 150000 })
    await page.waitForTimeout(1500)

    const insertedTxt = await page.locator('p.text-3xl').first().innerText().catch(() => '0')
    const inserted = parseInt(insertedTxt.replace(/\D/g, ''), 10) || 0
    const expandTxt = await page.locator('text=/Expandiu para \\d+ regiões/i').innerText().catch(() => '')
    const queries = parseInt((expandTxt.match(/\d+/) || ['0'])[0], 10) || 0

    check('Busca concluiu pelo fluxo real (UI)', inserted > 0 || /cadastrados/i.test(await page.locator('body').innerText()))
    check('Expansão automática disparou (selo na tela)', /Expandiu para/i.test(expandTxt), expandTxt)
    check('Quebrou o teto de ~50 (entregou > 50)', inserted > 50, `inserted=${inserted}, regiões=${queries}`)
    await page.screenshot({ path: os.tmpdir() + '/niche-e2e-result.png' })
    console.log(`\n>>> RESULTADO: ${inserted} leads adicionados, ${queries} regiões/consultas automáticas`)
  } catch (e) { R.push('FATAL — ' + e.message) }
  console.log('\n=== E2E: expansão automática de nicho ===')
  R.forEach(r => console.log(r))
  await browser.close()
  process.exit(0)
})()
