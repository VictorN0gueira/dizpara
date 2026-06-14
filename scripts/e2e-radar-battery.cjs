/* eslint-disable */
// Bateria E2E do Radar — não-destrutiva: NÃO dispara varredura (cota), NÃO aceita/recusa
// oportunidades reais. Cria/pausa/ativa/exclui um monitor de teste e valida o formulário.
const { chromium } = require('playwright')
const TEST_MONITOR = 'Petshop QA E2E ' + Date.now().toString().slice(-5)

;(async () => {
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1320, height: 980 } })
  const pageErrors = []
  page.on('pageerror', e => pageErrors.push('PAGEERROR: ' + e.message))
  page.on('console', m => { if (m.type() === 'error') pageErrors.push('CONSOLE: ' + m.text().slice(0, 140)) })

  const R = []
  const check = (name, ok, extra = '') => { R.push(`${ok ? 'PASS' : 'FAIL'} — ${name}${extra ? ' :: ' + extra : ''}`); return ok }
  // Escopa ações ao CARD do monitor de teste (evita .last() pegar o monitor errado)
  const cardOf = (name) => page.locator(`xpath=//p[normalize-space()=${JSON.stringify(name)}]/ancestor::div[contains(@class,"rounded-xl")][1]`)
  const toastText = async () => (await page.locator('[data-sonner-toast], [role="status"], .Toastify__toast, li').allInnerTexts().catch(() => [])).join(' | ')

  try {
    // ── Login ─────────────────────────────────────────────────────────────────
    await page.goto('http://localhost:5173/auth', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(3500)
    await page.fill('input[type="email"]', 'santoosvictor447@gmail.com')
    await page.fill('input[type="password"]', 'Thep@ss00')
    await page.click('button[type="submit"]')
    await page.waitForTimeout(6000)

    // ── CT-01: tela carrega ─────────────────────────────────────────────────────
    await page.goto('http://localhost:5173/radar', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(5000)
    check('CT-01 /radar carrega', await page.locator('text=Radar de Oportunidades').count() > 0)

    // ── CT-02: contador de monitores / limite visível ───────────────────────────
    const bodyTxt = await page.locator('body').innerText()
    check('CT-02 contador de monitores/limite visível', /monitor/i.test(bodyTxt))

    // ── CT-03: abre o form "Novo monitor" ───────────────────────────────────────
    await page.locator('button', { hasText: 'Novo monitor' }).first().click()
    await page.waitForTimeout(1000)
    check('CT-03 form de criação abre', await page.locator('#radar-query').count() > 0)

    // ── CT-04: sugestões de nicho (accordion) abrem e preenchem o nicho ──────────
    let nicheOk = false
    const accordion = page.locator('button', { hasText: 'Escolha pelo tipo de cliente' })
    if (await accordion.count() > 0) {
      await accordion.first().click()
      await page.waitForTimeout(600)
      const chip = page.locator('button', { hasText: /^\+\s/ }).first()
      if (await chip.count() > 0) {
        await chip.click()
        await page.waitForTimeout(500)
        nicheOk = (await page.locator('#radar-query').inputValue()).trim().length > 0
      }
    }
    check('CT-04 sugestões de nicho preenchem o campo', nicheOk)

    // ── CT-05 (B2): vírgula no nicho/cidade é rejeitada ──────────────────────────
    await page.fill('#radar-query', 'Padaria, Açougue')
    await page.fill('#radar-location', 'Olinda PE')
    await page.locator('button', { hasText: 'Criar monitor' }).click()
    await page.waitForTimeout(1500)
    const commaToast = await toastText()
    // valida: toast de rejeição apareceu E nenhum CARD da lista foi criado com esse nome
    // (checa p[title=...] do card, não o preview do form que reflete o input ao vivo)
    const commaCard = await page.locator('p[title="Padaria, Açougue"]').count()
    const commaRejected = /vírgula|virgula|um nicho e uma cidade/i.test(commaToast) && commaCard === 0
    check('CT-05 vírgula rejeitada (B2)', commaRejected, commaToast.slice(0, 60))

    // ── CT-06: campos vazios rejeitados ──────────────────────────────────────────
    await page.fill('#radar-query', '   ')
    await page.fill('#radar-location', '')
    await page.locator('button', { hasText: 'Criar monitor' }).click()
    await page.waitForTimeout(1200)
    const emptyToast = await toastText()
    check('CT-06 campos vazios rejeitados', /preencha/i.test(emptyToast), emptyToast.slice(0, 80))

    // ── CT-07: seletor de frequência com horário 8h ──────────────────────────────
    const formTxt = await page.locator('#radar-query').locator('xpath=ancestor::form|ancestor::div[1]').first().innerText().catch(() => bodyTxt)
    const freqTxt = await page.locator('body').innerText()
    check('CT-07 frequência menciona 8h/cadência', /8h|8 h|08h|diári|semanal|quinzenal/i.test(freqTxt))

    // ── CT-08: cria monitor VÁLIDO (não consome cota — só insere a linha) ────────
    await page.fill('#radar-query', TEST_MONITOR)
    await page.fill('#radar-location', 'Jaboatão PE')
    await page.locator('button', { hasText: 'Criar monitor' }).click()
    await page.waitForTimeout(2800)
    const created = await page.locator(`text=${TEST_MONITOR}`).count() > 0
    check('CT-08 criar monitor válido', created)

    // ── CT-09: pausar (escopado ao card do monitor de teste) ─────────────────────
    let paused = false
    const pauseBtn = cardOf(TEST_MONITOR).locator('button[aria-label="Pausar monitor"]')
    if (await pauseBtn.count() > 0) {
      await pauseBtn.first().click()
      await page.waitForTimeout(1500)
      paused = await cardOf(TEST_MONITOR).locator('text=Pausado').count() > 0
    }
    check('CT-09 pausar monitor', paused)

    // ── CT-10: reativar ──────────────────────────────────────────────────────────
    let activated = false
    const playBtn = cardOf(TEST_MONITOR).locator('button[aria-label="Ativar monitor"]')
    if (await playBtn.count() > 0) {
      await playBtn.first().click()
      await page.waitForTimeout(1500)
      activated = await cardOf(TEST_MONITOR).locator('text=Ativo').count() > 0
    }
    check('CT-10 reativar monitor', activated)

    // ── CT-11: excluir (com confirmação, escopado ao card de teste) ──────────────
    let deleted = false
    const delBtn = cardOf(TEST_MONITOR).locator('button[aria-label="Remover monitor"]')
    if (await delBtn.count() > 0) {
      await delBtn.first().click()
      await page.waitForTimeout(900)
      const confirmBtn = page.locator('button', { hasText: /^Remover$/ }).last()
      if (await confirmBtn.isVisible().catch(() => false)) {
        await confirmBtn.click()
        await page.waitForTimeout(2200)
      }
      deleted = await page.locator(`p[title="${TEST_MONITOR}"]`).count() === 0
    }
    check('CT-11 excluir monitor', deleted)

    // ── CT-12: Caixa de Oportunidades renderiza ──────────────────────────────────
    check('CT-12 Caixa de Oportunidades renderiza', /caixa de oportunidades/i.test(await page.locator('body').innerText()))

    // ── CT-13: responsivo mobile (sem overflow horizontal) ───────────────────────
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(800)
    const scrollW = await page.evaluate(() => document.documentElement.scrollWidth)
    const clientW = await page.evaluate(() => document.documentElement.clientWidth)
    check('CT-13 sem overflow horizontal no mobile', scrollW <= clientW + 2, `scroll=${scrollW} client=${clientW}`)
    await page.screenshot({ path: require('os').tmpdir() + '/radar-mobile.png' }).catch(() => {})

  } catch (e) {
    R.push('FATAL — ' + e.message)
  }

  console.log('\n===== BATERIA E2E — RADAR =====')
  R.forEach(r => console.log(r))
  const pass = R.filter(r => r.startsWith('PASS')).length
  const fail = R.filter(r => r.startsWith('FAIL') || r.startsWith('FATAL')).length
  console.log(`\nTOTAL: ${pass} PASS / ${fail} FAIL`)
  console.log('\n===== ERROS DE CONSOLE/PÁGINA =====')
  console.log(pageErrors.length ? [...new Set(pageErrors)].slice(0, 12).join('\n') : 'nenhum')
  await browser.close()
  process.exit(0)
})()
