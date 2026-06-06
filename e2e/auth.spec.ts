import { test, expect } from '@playwright/test'

const TEST_EMAIL = process.env.E2E_TEST_EMAIL ?? 'test@dizpara.com'
const TEST_PASSWORD = process.env.E2E_TEST_PASSWORD ?? 'Test@123456'

test.describe('Autenticação', () => {
  test('exibe página de login', async ({ page }) => {
    await page.goto('/auth')
    await expect(page.locator('form')).toBeVisible()
  })

  test('mostra erro com credenciais inválidas', async ({ page }) => {
    await page.goto('/auth')
    // Preencher com email/senha inválidos
    const inputs = await page.locator('input').all()
    if (inputs.length >= 2) {
      await inputs[0].fill('invalid@test.com')
      await inputs[1].fill('wrongpassword')
    }
    await page.locator('button[type="submit"]').click()
    // Aguardar mensagem de erro
    await page.waitForTimeout(2000)
    // Verificar que não foi redirecionado para dashboard
    await expect(page).not.toHaveURL(/\/dashboard/)
  })
})
