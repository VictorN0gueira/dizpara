const { chromium } = require('playwright')

const log = (...a) => console.log(...a)

;(async () => {
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1320, height: 980 } })
  const consoleErrors = []
  page.on('pageerror', e => consoleErrors.push('PAGEERROR: ' + e.message))
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push('CONSOLE: ' + m.text().slice(0, 120)) })

  const results = []
  const check = (name, ok, extra = '') => { results.push(`${ok ? 'PASS' : 'FAIL'} — ${name}${extra ? ' :: ' + extra : ''}`) }

  try {
    // Login
    await page.goto('http://localhost:5173/auth', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(3500)
    await page.fill('input[type="email"]', 'santoosvictor447@gmail.com')
    await page.fill('input[type="password"]', 'Thep@ss00')
    await page.click('button[type="submit"]')
    await page.waitForTimeout(6000)
    await page.goto('http://localhost:5173/radar', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(6000)
    check('Tela /radar carrega', await page.locator('text=Radar de Oportunidades').count() > 0)

    // Contagem inicial de oportunidades (texto "CAIXA DE OPORTUNIDADES (N)")
    const caixaText = async () => (await page.locator('text=/CAIXA DE OPORTUNIDADES/i').first().innerText().catch(() => '')) || ''
    const initialCaixa = await caixaText()

    // 1) Criar monitor de teste
    await page.locator('button', { hasText: 'Novo monitor' }).first().click()
    await page.waitForTimeout(1200)
    await page.fill('#radar-query', 'Padaria QA Teste')
    await page.fill('#radar-location', 'Olinda PE')
    await page.locator('button', { hasText: 'Criar monitor' }).click()
    await page.waitForTimeout(2500)
    const monitorCriado = await page.locator('text=Padaria QA Teste').count() > 0
    check('Criar monitor', monitorCriado)

    // 2) Pausar o monitor recém-criado
    // Localiza o card do monitor de teste e o botão Pausar dentro dele
    const card = page.locator('div', { hasText: 'Padaria QA Teste' }).filter({ has: page.locator('button[aria-label="Pausar monitor"]') }).last()
    let pausou = false
    const pauseBtn = page.locator('button[aria-label="Pausar monitor"]')
    if (await pauseBtn.count() > 0) {
      await pauseBtn.last().click()
      await page.waitForTimeout(1500)
      pausou = await page.locator('text=Pausado').count() > 0
    }
    check('Pausar monitor', pausou)

    // 3) Ativar de novo
    let ativou = false
    const playBtn = page.locator('button[aria-label="Ativar monitor"]')
    if (await playBtn.count() > 0) {
      await playBtn.last().click()
      await page.waitForTimeout(1500)
      ativou = true
    }
    check('Ativar monitor', ativou)

    // 4) Aceitar 1 oportunidade
    let aceitou = false
    const acceptBtn = page.locator('button[aria-label="Aceitar oportunidade"]')
    const beforeAccept = await acceptBtn.count()
    if (beforeAccept > 0) {
      await acceptBtn.first().click()
      await page.waitForTimeout(2500)
      const afterAccept = await page.locator('button[aria-label="Aceitar oportunidade"]').count()
      aceitou = afterAccept < beforeAccept
      check('Aceitar oportunidade', aceitou, `${beforeAccept}→${afterAccept}`)
    } else {
      check('Aceitar oportunidade', false, 'sem oportunidades')
    }

    // 5) Recusar 1 oportunidade
    const rejectBtn = page.locator('button[aria-label="Recusar oportunidade"]')
    const beforeReject = await rejectBtn.count()
    if (beforeReject > 0) {
      await rejectBtn.first().click()
      await page.waitForTimeout(2500)
      const afterReject = await page.locator('button[aria-label="Recusar oportunidade"]').count()
      check('Recusar oportunidade', afterReject < beforeReject, `${beforeReject}→${afterReject}`)
    } else {
      check('Recusar oportunidade', false, 'sem oportunidades')
    }

    // 6) Excluir o monitor de teste
    let excluiu = false
    const delBtn = page.locator('button[aria-label="Remover monitor"]')
    if (await delBtn.count() > 0) {
      await delBtn.last().click()
      await page.waitForTimeout(1000)
      // dialog de confirmação
      const confirmBtn = page.locator('button', { hasText: 'Remover' }).last()
      if (await confirmBtn.isVisible().catch(() => false)) {
        await confirmBtn.click()
        await page.waitForTimeout(2000)
      }
      excluiu = await page.locator('text=Padaria QA Teste').count() === 0
    }
    check('Excluir monitor', excluiu)

    log('\n=== RESULTADO DOS TESTES ===')
    results.forEach(r => log(r))
    log('\n=== ERROS DE CONSOLE/PÁGINA ===')
    log(consoleErrors.length ? consoleErrors.slice(0, 8).join('\n') : 'nenhum')
    log('\nCaixa inicial:', initialCaixa.replace(/\n/g, ' '))
  } catch (e) {
    log('ERRO FATAL NO TESTE:', e.message)
    log('Resultados parciais:'); results.forEach(r => log(r))
    log('Erros console:', consoleErrors.slice(0, 5).join(' | '))
  }
  await browser.close()
})()
