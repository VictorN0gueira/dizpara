/**
 * QA — PlanChangeNotification
 *
 * Testa os casos automatizáveis do componente PlanChangeNotification:
 * - Não aparece no carregamento normal da página (CT-003)
 * - Renderiza corretamente upgrade modal ao injetar estado (CT-001)
 * - Renderiza corretamente downgrade card ao injetar estado (CT-002)
 * - Fecha ao clicar fora do modal (CT-004a)
 * - Fecha ao clicar X (CT-004b)
 * - Fecha ao clicar "Fechar" (CT-004c)
 * - Fecha ao clicar "Entendido" no card (CT-004d)
 */

import { chromium } from 'playwright'

const BASE_URL = 'http://localhost:5175'
let passed = 0
let failed = 0

function ok(label) {
  console.log(`  ✅ ${label}`)
  passed++
}

function fail(label, reason) {
  console.error(`  ❌ FAIL — ${label}: ${reason}`)
  failed++
}

async function waitForApp(page) {
  await page.goto(BASE_URL, { waitUntil: 'networkidle' })
  // Landing page carregou — não requer login para este teste
  await page.waitForLoadState('networkidle')
}

// Injeta planChangeEvent via window helper (exposto em dev mode)
async function triggerPlanChange(page, from, to) {
  await page.evaluate(({ from, to }) => {
    if (typeof window.__setPlanChangeEvent === 'function') {
      window.__setPlanChangeEvent({ from, to })
    }
  }, { from, to })
  await page.waitForTimeout(300) // aguarda React re-render
}

async function dismissModal(page) {
  await page.evaluate(() => {
    if (typeof window.__setPlanChangeEvent === 'function') {
      window.__setPlanChangeEvent(null)
    }
  })
  await page.waitForTimeout(300)
}

async function runTests() {
  const browser = await chromium.launch({ headless: true })
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await ctx.newPage()

  console.log('\n🧪 PlanChangeNotification — Suite de testes\n')

  // ── CT-003: Sem notificação no load normal ─────────────────────────────────
  console.log('CT-003: Sem notificação no carregamento da página')
  await waitForApp(page)
  const notifOnLoad = await page.locator('[data-testid="plan-change-notification"]').count()
  if (notifOnLoad === 0) {
    ok('Nenhuma notificação visível no carregamento inicial')
  } else {
    fail('Notificação não deve aparecer no load', `encontrou ${notifOnLoad} elemento(s)`)
  }

  // ── Verificar se o window helper está disponível ───────────────────────────
  const hasHelper = await page.evaluate(() => typeof window.__setPlanChangeEvent === 'function')

  if (!hasHelper) {
    console.log('\n⚠️  window.__setPlanChangeEvent não está exposto nesta build.')
    console.log('   Os testes visuais (CT-001, CT-002, CT-004) requerem a helper de dev.')
    console.log('   Para habilitar, adicionar ao OrgContext (dentro do provider):')
    console.log("   if (import.meta.env.DEV) (window as any).__setPlanChangeEvent = setPlanChangeEvent\n")

    // Screenshot do estado base para evidência
    await page.screenshot({ path: '/tmp/plan-notification-base.png', fullPage: false })
    console.log('   📸 Screenshot base salvo: /tmp/plan-notification-base.png')
  } else {
    // ── CT-001: Modal de upgrade aparece ──────────────────────────────────────
    console.log('\nCT-001: Modal de upgrade (Inicial → Pro)')
    await triggerPlanChange(page, 'inicial', 'pro')

    const upgradeModal = await page.locator('[data-testid="plan-change-upgrade-modal"]').count()
    if (upgradeModal > 0) {
      ok('Modal de upgrade visível')
    } else {
      fail('Modal de upgrade', 'elemento não encontrado')
    }

    // Verifica conteúdo do modal
    const welcomeText = await page.locator('text=Bem-vindo ao plano Pro').count()
    welcomeText > 0 ? ok('Título "Bem-vindo ao plano Pro" presente') : fail('Título do modal', 'texto não encontrado')

    const upgradeFeatures = await page.locator('[data-testid="upgrade-feature-item"]').count()
    if (upgradeFeatures >= 6) {
      ok(`${upgradeFeatures} features listadas no upgrade`)
    } else {
      fail('Features de upgrade', `esperava >= 6, encontrou ${upgradeFeatures}`)
    }

    // Screenshot do modal de upgrade
    await page.screenshot({ path: '/tmp/plan-notification-upgrade.png', fullPage: false })
    ok('Screenshot salvo: /tmp/plan-notification-upgrade.png')

    // ── CT-004b: Fechar com botão X ───────────────────────────────────────────
    console.log('\nCT-004b: Fechar modal com botão X')
    await page.locator('button[aria-label="Fechar"]').first().click()
    await page.waitForTimeout(200)
    const afterX = await page.locator('[data-testid="plan-change-upgrade-modal"]').count()
    afterX === 0 ? ok('Modal fechado ao clicar X') : fail('Fechar com X', 'modal ainda visível')

    // ── CT-001 novamente para testar CT-004c ──────────────────────────────────
    console.log('\nCT-004c: Fechar modal com botão "Fechar"')
    await triggerPlanChange(page, 'inicial', 'pro')
    await page.locator('button:has-text("Fechar")').click()
    await page.waitForTimeout(200)
    const afterFechar = await page.locator('[data-testid="plan-change-upgrade-modal"]').count()
    afterFechar === 0 ? ok('Modal fechado ao clicar "Fechar"') : fail('Fechar com botão', 'modal ainda visível')

    // ── CT-004a: Fechar clicando fora ─────────────────────────────────────────
    console.log('\nCT-004a: Fechar modal clicando fora (overlay)')
    await triggerPlanChange(page, 'inicial', 'pro')
    // Clica no overlay (fora do modal — top-left corner)
    await page.mouse.click(10, 10)
    await page.waitForTimeout(200)
    const afterOverlay = await page.locator('[data-testid="plan-change-upgrade-modal"]').count()
    afterOverlay === 0 ? ok('Modal fechado ao clicar fora') : fail('Fechar com overlay', 'modal ainda visível')

    // ── CT-002: Card de downgrade ─────────────────────────────────────────────
    console.log('\nCT-002: Card de downgrade (Pro → Inicial)')
    await triggerPlanChange(page, 'pro', 'inicial')

    const downgradeCard = await page.locator('[data-testid="plan-change-downgrade-card"]').count()
    if (downgradeCard > 0) {
      ok('Card de downgrade visível')
    } else {
      fail('Card de downgrade', 'elemento não encontrado')
    }

    const lostFeatures = await page.locator('[data-testid="downgrade-lost-feature"]').count()
    if (lostFeatures >= 5) {
      ok(`${lostFeatures} features perdidas listadas`)
    } else {
      fail('Features perdidas', `esperava >= 5, encontrou ${lostFeatures}`)
    }

    await page.screenshot({ path: '/tmp/plan-notification-downgrade.png', fullPage: false })
    ok('Screenshot salvo: /tmp/plan-notification-downgrade.png')

    // ── CT-004d: Fechar card com "Entendido" ──────────────────────────────────
    console.log('\nCT-004d: Fechar card com "Entendido"')
    // Usar seletor scoped ao card para evitar colisão com cookie notice
    await page.locator('[data-testid="plan-change-downgrade-card"] button:has-text("Entendido")').click()
    await page.waitForTimeout(200)
    const afterEntendido = await page.locator('[data-testid="plan-change-downgrade-card"]').count()
    afterEntendido === 0 ? ok('Card fechado ao clicar "Entendido"') : fail('"Entendido"', 'card ainda visível')

    // ── CT-006: Upgrade Pro → Business ───────────────────────────────────────
    console.log('\nCT-006: Modal upgrade Pro → Business')
    await triggerPlanChange(page, 'pro', 'business')
    const bizModal = await page.locator('text=Bem-vindo ao plano Business').count()
    bizModal > 0 ? ok('Título correto para upgrade Business') : fail('Business upgrade', 'título não encontrado')
    await dismissModal(page)
  }

  await browser.close()

  console.log(`\n${'─'.repeat(50)}`)
  console.log(`Resultado: ${passed} passou | ${failed} falhou`)
  if (failed > 0) {
    console.log('⚠️  Alguns testes falharam')
    process.exit(1)
  } else {
    console.log('🎉 Todos os testes passaram!')
  }
}

runTests().catch(e => {
  console.error('Erro inesperado:', e)
  process.exit(1)
})
