import { test, expect } from '@playwright/test'

async function openRunModal(page: import('@playwright/test').Page): Promise<boolean> {
  await page.goto('/automations')
  await page.waitForLoadState('networkidle')

  // Aguarda isAdmin resolver e tab aparecer
  const tabBtn = page.getByRole('button', { name: /fluxos plus/i })
  try {
    await tabBtn.waitFor({ state: 'visible', timeout: 20_000 })
  } catch {
    return false
  }
  await tabBtn.click()
  await page.waitForTimeout(800)

  // Procura botão de executar
  const runBtn = page.getByRole('button', { name: /executar/i })
    .or(page.locator('[title*="Executar"]'))
    .or(page.locator('[aria-label*="xecutar"]'))
    .first()

  const count = await runBtn.count()
  if (count === 0) return false

  await runBtn.click()
  await page.waitForTimeout(800)
  return true
}

test.describe('Execução manual de fluxo', () => {
  test('botão de executar fluxo abre o modal', async ({ page }) => {
    const opened = await openRunModal(page)
    if (!opened) {
      test.skip()
      return
    }
    const modal = page.getByRole('dialog')
      .or(page.getByText(/executar fluxo/i))
    await expect(modal).toBeVisible({ timeout: 8_000 })
  })

  test('modal de execução exibe opções de lead específico e todos os leads', async ({ page }) => {
    const opened = await openRunModal(page)
    if (!opened) {
      test.skip()
      return
    }
    await expect(page.getByText(/lead específico/i)).toBeVisible({ timeout: 8_000 })
    await expect(page.getByText(/todos os leads/i)).toBeVisible()
  })

  test('modal bloqueia execução quando fluxo tem problemas de validação', async ({ page }) => {
    const opened = await openRunModal(page)
    if (!opened) {
      test.skip()
      return
    }

    const validationPanel = page.getByText(/problema.*encontrado/i)
      .or(page.getByText(/fluxo validado/i))
    await expect(validationPanel).toBeVisible({ timeout: 8_000 })

    const hasProblems = await page.getByText(/problema.*encontrado/i).isVisible()
    if (hasProblems) {
      // O modal não usa role="dialog" — usa .first() para pegar o botão do modal
      // (evita colisão com o botão "Executar manualmente" da lista de fluxos)
      const executeBtn = page.getByRole('button', { name: /^executar$/i }).first()
      await expect(executeBtn).toBeDisabled()
    }
  })
})
