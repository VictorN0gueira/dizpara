/* eslint-disable */
// NÃO-DESTRUTIVO: abre o diálogo de "Recusar (N)" e CANCELA — nunca confirma.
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
    await page.goto('http://localhost:5173/radar', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(5000)

    const rejectBtn = page.locator('button', { hasText: /^Recusar (todas|\()/ })
    check('Botão "Recusar (N)" presente na Caixa', await rejectBtn.count() > 0)
    await page.screenshot({ path: os.tmpdir() + '/reject-bar.png' })

    if (await rejectBtn.count() > 0) {
      await rejectBtn.first().click()
      await page.waitForTimeout(900)
      const dialogOpen = await page.locator('text=/Recusar \\d+ oportunidade/i').count() > 0
      check('Diálogo de confirmação abre', dialogOpen)
      await page.screenshot({ path: os.tmpdir() + '/reject-dialog.png' })
      // CANCELA — não confirma (preserva as oportunidades reais)
      const cancel = page.locator('button', { hasText: /^(Cancelar|Voltar)$/ }).last()
      if (await cancel.isVisible().catch(() => false)) { await cancel.click(); await page.waitForTimeout(600) }
      const stillThere = await page.locator('text=/CAIXA DE OPORTUNIDADES/i').count() > 0
      check('Cancelado sem recusar (Caixa intacta)', stillThere)
    }
  } catch (e) { R.push('FATAL — ' + e.message) }
  console.log('\n=== VERIFICAÇÃO: recusar em lote ===')
  R.forEach(r => console.log(r))
  await browser.close()
  process.exit(0)
})()
