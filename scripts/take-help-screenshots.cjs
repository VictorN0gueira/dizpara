/**
 * Script para tirar screenshots de cada página do DizPara para a Central de Ajuda.
 * Uso: node scripts/take-help-screenshots.js
 */

const { chromium } = require('playwright')
const path = require('path')
const fs = require('fs')

const BASE_URL = 'https://dizpara.com'
const EMAIL = 'santoosvictor447@gmail.com'
const PASSWORD = 'Thep@ss00'
const OUT_DIR = path.join(__dirname, '..', 'public', 'help')

const VIEWPORT = { width: 1280, height: 800 }

async function shot(page, name, opts = {}) {
  const file = path.join(OUT_DIR, `${name}.png`)
  await page.screenshot({ path: file, fullPage: false, ...opts })
  console.log(`  ✓ ${name}.png`)
}

async function waitReady(page) {
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {})
  await page.waitForTimeout(800)
}

;(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true })

  const browser = await chromium.launch({ headless: true })
  const ctx = await browser.newContext({ viewport: VIEWPORT })
  const page = await ctx.newPage()

  // ── 1. Login ─────────────────────────────────────────────────────────────
  console.log('\n[1/13] Login...')
  await page.goto(`${BASE_URL}/auth`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(1000)
  await shot(page, '00-login')

  // Preenche credenciais
  await page.fill('input[type="email"]', EMAIL)
  await page.fill('input[type="password"]', PASSWORD)
  await page.click('button[type="submit"]')
  await page.waitForURL(`${BASE_URL}/dashboard`, { timeout: 20000 })
  await waitReady(page)

  // ── 2. Dashboard ─────────────────────────────────────────────────────────
  console.log('[2/13] Dashboard...')
  await shot(page, '01-dashboard')

  // ── 3. Leads ─────────────────────────────────────────────────────────────
  console.log('[3/13] Leads...')
  await page.goto(`${BASE_URL}/leads`, { waitUntil: 'networkidle' })
  await waitReady(page)
  await shot(page, '02-leads')

  // Modal buscar leads
  const searchBtn = page.locator('button').filter({ hasText: /buscar leads/i }).first()
  if (await searchBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
    await searchBtn.click()
    await page.waitForTimeout(800)
    await shot(page, '02b-leads-buscar-modal')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(400)
  }

  // ── 4. Pipeline ──────────────────────────────────────────────────────────
  console.log('[4/13] Pipeline...')
  await page.goto(`${BASE_URL}/pipeline`, { waitUntil: 'networkidle' })
  await waitReady(page)
  await shot(page, '03-pipeline')

  // ── 5. Campanhas (lista) ─────────────────────────────────────────────────
  console.log('[5/13] Campanhas...')
  await page.goto(`${BASE_URL}/campaigns`, { waitUntil: 'networkidle' })
  await waitReady(page)
  await shot(page, '04-campanhas')

  // Modal nova campanha
  const newCampBtn = page.locator('button').filter({ hasText: /nova campanha/i }).first()
  if (await newCampBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
    await newCampBtn.click()
    await page.waitForTimeout(800)
    await shot(page, '04b-campanhas-criar')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(400)
  }

  // Detalhe de uma campanha (primeira da lista)
  const firstCamp = page.locator('table tbody tr').first()
  if (await firstCamp.isVisible({ timeout: 3000 }).catch(() => false)) {
    await firstCamp.click()
    await waitReady(page)
    await shot(page, '04c-campanha-detalhe')
    await page.goBack()
    await waitReady(page)
  }

  // ── 6. Automações ─────────────────────────────────────────────────────────
  console.log('[6/13] Automações...')
  await page.goto(`${BASE_URL}/automations`, { waitUntil: 'networkidle' })
  await waitReady(page)
  await shot(page, '05-automacoes')

  // ── 7. Grupos ─────────────────────────────────────────────────────────────
  console.log('[7/13] Grupos...')
  await page.goto(`${BASE_URL}/groups`, { waitUntil: 'networkidle' })
  await waitReady(page)
  await shot(page, '06-grupos')

  // ── 8. Smart Lists ────────────────────────────────────────────────────────
  console.log('[8/13] Smart Lists...')
  await page.goto(`${BASE_URL}/smart-lists`, { waitUntil: 'networkidle' })
  await waitReady(page)
  await shot(page, '07-smart-lists')

  // ── 9. Formulários ────────────────────────────────────────────────────────
  console.log('[9/13] Formulários...')
  await page.goto(`${BASE_URL}/forms`, { waitUntil: 'networkidle' })
  await waitReady(page)
  await shot(page, '08-formularios')

  // ── 10. Calendário ────────────────────────────────────────────────────────
  console.log('[10/13] Calendário...')
  await page.goto(`${BASE_URL}/calendar`, { waitUntil: 'networkidle' })
  await waitReady(page)
  await shot(page, '09-calendario')

  // ── 11. Conexões ──────────────────────────────────────────────────────────
  console.log('[11/13] Conexões...')
  await page.goto(`${BASE_URL}/connections`, { waitUntil: 'networkidle' })
  await waitReady(page)
  await shot(page, '10-conexoes')

  // ── 12. Faturamento ───────────────────────────────────────────────────────
  console.log('[12/13] Faturamento...')
  await page.goto(`${BASE_URL}/billing`, { waitUntil: 'networkidle' })
  await waitReady(page)
  await shot(page, '11-faturamento')

  // ── 13. Configurações ─────────────────────────────────────────────────────
  console.log('[13/13] Configurações...')
  await page.goto(`${BASE_URL}/settings`, { waitUntil: 'networkidle' })
  await waitReady(page)
  await shot(page, '12-configuracoes')

  await browser.close()
  console.log(`\nPronto! ${fs.readdirSync(OUT_DIR).length} screenshots em public/help/\n`)
})()
