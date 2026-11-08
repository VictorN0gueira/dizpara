import { test, expect } from '@playwright/test'

// Autocomplete de cidades do IBGE + raio visual (Fases 0-5 do plano de
// 2026-10-16). Testa só a INTERAÇÃO da UI -- nunca clica no botão final
// "Buscar leads": isso dispara a Places API de verdade e consome cota real
// da conta de teste, o que um E2E que pode rodar repetidamente não deveria
// fazer sozinho. QA com busca real de ponta a ponta é feito manualmente
// (ver docs do plano, Fase 8).

async function openSearchModal(page: import('@playwright/test').Page) {
  await page.goto('/leads')
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name: /buscar no maps/i }).click()
  await page.waitForSelector('[data-testid="lead-search-modal"]', { timeout: 8_000 })
}

test.describe('Autocomplete de cidades (IBGE)', () => {
  test('digitar um prefixo mostra sugestões e clicar adiciona a cidade como chip', async ({ page }) => {
    await openSearchModal(page)

    const cityInput = page.locator('[data-testid="lead-search-modal"] input[type="text"]').last()
    await cityInput.fill('vitoria da')

    const suggestion = page.getByText(/Vitória da Conquista.*BA/i)
    await expect(suggestion).toBeVisible({ timeout: 5_000 })
    await suggestion.click()

    // Chip da cidade selecionada aparece; o campo de texto esvazia.
    await expect(page.getByText(/Vitória da Conquista.*—.*BA/)).toBeVisible()
    await expect(cityInput).toHaveValue('')
  })

  test('texto livre continua funcionando sem escolher sugestão (regressão)', async ({ page }) => {
    await openSearchModal(page)

    const cityInput = page.locator('[data-testid="lead-search-modal"] input[type="text"]').last()
    await cityInput.fill('Uma Cidade Qualquer Digitada')
    // Não clica em nenhuma sugestão -- o texto livre deve continuar no campo.
    await expect(cityInput).toHaveValue('Uma Cidade Qualquer Digitada')
  })
})

test.describe('Raio de expansão visual', () => {
  test('escolher uma cidade libera o toggle de raio; ligar mostra o mapa e o slider', async ({ page }) => {
    await openSearchModal(page)

    const cityInput = page.locator('[data-testid="lead-search-modal"] input[type="text"]').last()
    await cityInput.fill('sao paulo')
    await page.getByText(/^São Paulo.*—.*SP/).click()

    const radiusToggle = page.getByRole('button', { name: /escolher raio de expansão/i })
    await expect(radiusToggle).toBeEnabled()
    await radiusToggle.click()

    // Mapa (Leaflet, lazy-loaded) e slider aparecem.
    await expect(page.locator('.leaflet-container')).toBeVisible({ timeout: 10_000 })
    // O modal tem outros ranges além do raio: os sliders de distribuição por cidade (max=100) e, no modo
    // personalizado, o de quantidade (max = min(500, restante), que pode valer 200 e colidir com um seletor por
    // max). `input[type="range"]` sozinho casava vários elementos e o Playwright recusava (strict mode). O do
    // raio tem data-testid próprio, que não depende de nenhum número fixo.
    const slider = page.getByTestId('radius-slider')
    await expect(slider).toBeVisible()

    // Mover o slider atualiza o texto do raio exibido.
    await slider.fill('50')
    await expect(page.getByText('50 km')).toBeVisible()
  })

  test('sem nenhuma cidade selecionada, o toggle de raio fica desabilitado', async ({ page }) => {
    await openSearchModal(page)
    const radiusToggle = page.getByRole('button', { name: /escolher raio de expansão/i })
    await expect(radiusToggle).toBeDisabled()
  })
})
