import { expect, test } from '@playwright/test'

// Tela "API e Integrações" (/api) contra produção real: cria um token de leitura,
// confirma que o segredo aparece UMA vez (modal "Copie agora"), revoga, e percorre
// as abas Webhooks e Referência. Nunca lê/loga o valor do token -- só confere o
// formato. O token de teste é revogado no próprio teste; o registro revogado
// ("E2E UI token") é removido depois por quem rodou (ver docs/api/README.md).
//
// Rodar: E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=... pnpm exec playwright test --project=prod e2e/prod/api-integrations.spec.ts

const TOKEN_FORMAT = /dzp_live_[0-9a-f]{64}/

test.describe('API e Integrações (produção)', () => {
  test('cria e revoga um token, e navega pelas abas Webhooks e Referência', async ({ page }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))

    await page.goto('/api')
    await expect(page.getByRole('heading', { name: 'API e Integrações' })).toBeVisible()
    // Dados para integrar: URL base e ID da organização (copiáveis)
    await expect(page.getByText('https://api.dizpara.com/v1').first()).toBeVisible()
    await expect(page.getByText(/ID da (sua )?organiza/i).first()).toBeVisible()

    // ── criar token ────────────────────────────────────────────────────────
    await page.getByRole('button', { name: 'Criar token' }).first().click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('Criar token de API')).toBeVisible()
    await dialog.getByPlaceholder('Ex.: N8N produção').fill('E2E UI token')
    await dialog.getByText('Somente leitura').first().click()
    await dialog.getByRole('button', { name: 'Criar token' }).click()

    // modal "Copie agora": o segredo existe na tela, uma vez, e só fecha com a confirmação
    await expect(page.getByText('Copie agora: não será mostrado de novo.')).toBeVisible({ timeout: 20_000 })
    const bodyText = await page.locator('body').innerText()
    expect(TOKEN_FORMAT.test(bodyText), 'o token completo deve aparecer no modal').toBe(true)
    await page.keyboard.press('Escape')
    await expect(page.getByText('Copie agora: não será mostrado de novo.')).toBeVisible() // Esc não fecha
    await page.getByLabel('Já copiei o token e guardei em um local seguro').check()
    await page.getByRole('button', { name: 'Concluir' }).click()
    await expect(page.getByText('Copie agora: não será mostrado de novo.')).toBeHidden()

    // depois de fechar, o segredo nunca mais aparece na tela
    const afterClose = await page.locator('body').innerText()
    expect(TOKEN_FORMAT.test(afterClose), 'o token completo não pode continuar na tela').toBe(false)

    // ── token na lista e revogação ─────────────────────────────────────────
    await expect(page.getByText('E2E UI token').first()).toBeVisible()
    await page.getByRole('button', { name: 'Revogar token E2E UI token' }).click()
    await page.getByRole('button', { name: 'Revogar token', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Revogar token E2E UI token' })).toHaveCount(0, { timeout: 15_000 })

    // ── aba Webhooks ───────────────────────────────────────────────────────
    await page.getByRole('tab', { name: /Webhooks/ }).click()
    await expect(page.getByRole('tabpanel')).toBeVisible()

    // ── aba Referência ─────────────────────────────────────────────────────
    await page.getByRole('tab', { name: /Refer/ }).click()
    // Painel EXTERNO da aba (as amostras cURL/Postman/N8N têm tabpanels aninhados).
    const panel = page.getByRole('tabpanel', { name: 'Referência' })
    await expect(panel.getByRole('heading', { name: 'Visão geral' })).toBeVisible({ timeout: 15_000 })
    // O placeholder do token aparece nos exemplos da seção "Autenticação" (a "Visão geral" é a primeira aberta).
    await page.getByRole('button', { name: 'Autenticação' }).first().click()
    await expect(panel.getByText('dzp_live_SEU_TOKEN').first()).toBeVisible({ timeout: 15_000 })
    expect(TOKEN_FORMAT.test(await panel.innerText()), 'a referência só usa o placeholder, nunca um token real').toBe(false)

    // Uma rota que gasta cota, achada pela busca da própria referência.
    await page.getByPlaceholder(/Buscar por rota/).fill('leads/search')
    await page.getByRole('button', { name: /leads\/search/ }).first().click()
    await expect(panel.getByText('Idempotency-Key').first()).toBeVisible({ timeout: 15_000 })
    const search = await panel.innerText()
    expect(search).toContain('/leads/search')
    expect(TOKEN_FORMAT.test(search)).toBe(false)

    expect(pageErrors, `erros de JavaScript na tela: ${pageErrors.join(' | ')}`).toEqual([])
  })

  test('celular (375px): sem rolagem horizontal nas três abas', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    await page.goto('/api')
    await expect(page.getByRole('heading', { name: 'API e Integrações' })).toBeVisible()
    for (const tab of [/Tokens/, /Webhooks/, /Refer/]) {
      await page.getByRole('tab', { name: tab }).click()
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(overflow, `rolagem horizontal na aba ${tab}`).toBeLessThanOrEqual(1)
    }
  })
})
