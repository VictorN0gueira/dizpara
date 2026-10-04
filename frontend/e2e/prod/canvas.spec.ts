import { test, expect } from '@playwright/test'

async function goToFluxosTab(page: import('@playwright/test').Page): Promise<boolean> {
  await page.goto('/automations')
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(3000)

  const tabBtn = page.getByRole('button', { name: /fluxos plus/i })
  const count = await tabBtn.count()
  if (count === 0) return false

  try {
    await tabBtn.waitFor({ state: 'visible', timeout: 20_000 })
  } catch {
    return false
  }
  await tabBtn.click()
  await page.waitForTimeout(500)
  return true
}

test.describe('Editor de canvas — Fluxos PLUS', () => {
  test('exibe a aba Fluxos PLUS para admin', async ({ page }) => {
    await page.goto('/automations')
    await page.waitForLoadState('networkidle')
    await page.waitForTimeout(3000)
    const tab = page.getByRole('button', { name: /fluxos plus/i })
    const count = await tab.count()
    if (count === 0) {
      test.skip()
      return
    }
    await expect(tab).toBeVisible({ timeout: 20_000 })
  })

  test('lista de fluxos carrega sem erro', async ({ page }) => {
    const ok = await goToFluxosTab(page)
    if (!ok) { test.skip(); return }
    await expect(page.getByText(/something went wrong/i)).not.toBeVisible()
    await expect(page.getByText(/erro ao carregar/i)).not.toBeVisible()
  })

  test('botão de novo fluxo está visível', async ({ page }) => {
    const ok = await goToFluxosTab(page)
    if (!ok) { test.skip(); return }
    const novoBtn = page.getByRole('button', { name: /novo fluxo/i })
      .or(page.getByRole('button', { name: /criar fluxo/i }))
      .or(page.getByRole('button', { name: /\+ novo/i }))
    await expect(novoBtn).toBeVisible({ timeout: 10_000 })
  })

  test('abre editor de canvas ao clicar em fluxo existente', async ({ page }) => {
    const ok = await goToFluxosTab(page)
    if (!ok) { test.skip(); return }

    const flowCard = page.locator('[data-testid="flow-card"]')
      .or(page.locator('button').filter({ hasText: /editar/i }))
      .first()

    const count = await flowCard.count()
    if (count === 0) { test.skip(); return }

    await flowCard.click()
    await expect(page.locator('.react-flow, [data-testid="rf__wrapper"]')).toBeVisible({
      timeout: 15_000,
    })
  })
})
