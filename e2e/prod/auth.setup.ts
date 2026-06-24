import { test as setup } from '@playwright/test'
import { fileURLToPath } from 'url'
import path from 'path'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const AUTH_FILE = path.join(__dirname, '.auth/state.json')

const EMAIL = 'santoosvictor447@gmail.com'
const PASSWORD = 'Thep@ss00'

setup('autenticar na plataforma', async ({ page }) => {
  await page.goto('/auth')

  // Aguarda o formulário carregar
  await page.waitForSelector('input[type="email"], input[placeholder*="mail"], input[name="email"]', {
    timeout: 15_000,
  })

  // Preenche email
  const emailInput = page.locator('input[type="email"]').first()
    .or(page.locator('input[placeholder*="mail"]').first())
    .or(page.locator('input[name="email"]').first())
  await emailInput.fill(EMAIL)

  // Preenche senha
  const passwordInput = page.locator('input[type="password"]').first()
  await passwordInput.fill(PASSWORD)

  // Submete
  await page.locator('button[type="submit"]').click()

  // Aguarda redirecionamento pós-login (dashboard ou qualquer rota autenticada)
  await page.waitForURL(/\/(dashboard|leads|automations|campaigns|analytics|settings)/, {
    timeout: 30_000,
  })

  // Salva estado de autenticação
  await page.context().storageState({ path: AUTH_FILE })
})
