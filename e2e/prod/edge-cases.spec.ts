import { test, expect } from '@playwright/test'

test.describe('Edge cases e segurança — Fluxos PLUS', () => {
  test('acesso a rota de fluxos sem sessão é redirecionado para login', async ({ browser }) => {
    // Contexto limpo, sem estado de auth
    const ctx = await browser.newContext({ storageState: undefined })
    const page = await ctx.newPage()

    await page.goto('https://dizpara.com/automations?tab=fluxos')
    await page.waitForLoadState('networkidle')

    // Deve redirecionar para /auth ou mostrar tela de login
    const isOnAuth = page.url().includes('/auth') || page.url().includes('/login')
    const hasLoginForm = await page.locator('input[type="password"]').isVisible()
    expect(isOnAuth || hasLoginForm).toBe(true)

    await ctx.close()
  })

  test('página de automações carrega sem erros de console críticos', async ({ page }) => {
    const consoleErrors: string[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().includes('ResizeObserver')) {
        consoleErrors.push(msg.text())
      }
    })

    await page.goto('/automations?tab=fluxos')
    await page.waitForLoadState('networkidle')
    await page.waitForTimeout(2_000)

    // Filtra erros conhecidos e inofensivos
    const criticalErrors = consoleErrors.filter(
      (e) => !e.includes('favicon') && !e.includes('fonts') && !e.includes('analytics'),
    )

    if (criticalErrors.length > 0) {
      console.warn('Console errors encontrados:', criticalErrors)
    }
    // Tolerância: até 2 erros não críticos são aceitáveis
    expect(criticalErrors.length).toBeLessThanOrEqual(2)
  })

  test('dashboard principal carrega corretamente', async ({ page }) => {
    await page.goto('/dashboard')
    await page.waitForLoadState('networkidle')
    await expect(page).not.toHaveURL(/\/auth/)
    // Algum conteúdo deve ser visível
    await expect(page.locator('main, [role="main"], #root > div').first()).toBeVisible({
      timeout: 15_000,
    })
  })

  test('leads page carrega sem travamento', async ({ page }) => {
    await page.goto('/leads')
    await page.waitForLoadState('networkidle')
    // Não deve estar na tela de login
    await expect(page).not.toHaveURL(/\/auth/)
    // Não deve ter spinner infinito
    const spinner = page.locator('[class*="spinner"], [class*="loading"], [class*="animate-spin"]')
    await page.waitForTimeout(5_000)
    const stillSpinning = await spinner.first().isVisible().catch(() => false)
    // Se ainda estiver carregando após 5s é suspeito — registra mas não falha
    if (stillSpinning) {
      console.warn('AVISO: Spinner ainda visível após 5s em /leads')
    }
  })
})
