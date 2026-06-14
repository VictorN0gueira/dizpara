const { chromium } = require('playwright')
;(async () => {
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1320, height: 980 } })
  try {
    await page.goto('http://localhost:5173/auth', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(3500)
    await page.fill('input[type="email"]', 'santoosvictor447@gmail.com')
    await page.fill('input[type="password"]', 'Thep@ss00')
    await page.click('button[type="submit"]')
    await page.waitForTimeout(6000)
    await page.goto('http://localhost:5173/radar', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(6000)
    await page.screenshot({ path: 'public/help/13-radar.png' })
    console.log('shot 1 ok')

    const novoBtn = page.locator('button', { hasText: 'Novo monitor' }).first()
    if (await novoBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      await novoBtn.click()
      await page.waitForTimeout(1500)
      const nicho = page.locator('input[placeholder*="odontol"]').first()
      const cidade = page.locator('input[placeholder*="Recife"]').first()
      if (await nicho.isVisible().catch(() => false)) await nicho.fill('Restaurante')
      if (await cidade.isVisible().catch(() => false)) await cidade.fill('São Paulo SP')
      await page.waitForTimeout(800)
      await page.screenshot({ path: 'public/help/13b-radar-modal.png' })
      console.log('shot 2 ok')
    } else {
      console.log('botao novo monitor nao encontrado')
    }
  } catch (e) {
    console.log('ERRO:', e.message)
  }
  await browser.close()
})()
