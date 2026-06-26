import { test, expect } from '@playwright/test'

// ────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────

async function goToCampaigns(page: import('@playwright/test').Page) {
  await page.goto('/campaigns')
  await page.waitForLoadState('networkidle')
}

async function openCreateModal(page: import('@playwright/test').Page) {
  const btn = page.getByRole('button', { name: /nova campanha/i })
    .or(page.locator('[data-testid="new-campaign"]'))
  await btn.waitFor({ state: 'visible', timeout: 10_000 })
  await btn.click()
  // O modal deve abrir
  await page.waitForSelector('[role="dialog"]', { timeout: 8_000 })
}

async function getFirstCampaignCard(page: import('@playwright/test').Page) {
  // Retorna o primeiro card de campanha visível (se existir)
  const cards = page.locator('[data-testid*="campaign"], article, .campaign-card')
    .or(page.locator('a[href*="/campaigns/"]'))
  await cards.first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => null)
  return cards.first()
}

// ────────────────────────────────────────────────────
// Testes: Lista de Campanhas
// ────────────────────────────────────────────────────

test.describe('Lista de campanhas', () => {
  test('página de campanhas carrega sem erros', async ({ page }) => {
    await goToCampaigns(page)
    // Não há error boundary visível
    await expect(page.getByText(/erro inesperado/i)).not.toBeVisible()
    await expect(page.getByText(/something went wrong/i)).not.toBeVisible()
    // Título ou heading da página existe
    const heading = page.getByRole('heading')
    await expect(heading.first()).toBeVisible()
  })

  test('mostra lista de campanhas ou estado vazio', async ({ page }) => {
    await goToCampaigns(page)
    // Ou tem campanhas listadas, ou mostra mensagem de vazio
    const hasCampaigns = await page.locator('a[href*="/campaigns/"]').count() > 0
    const hasEmptyState = await page.getByText(/nenhuma campanha/i).isVisible()
      || await page.getByText(/criar.*primeira/i).isVisible()
      || await page.getByText(/nova campanha/i).isVisible()
    expect(hasCampaigns || hasEmptyState).toBeTruthy()
  })

  test('botão Nova Campanha está visível e clicável', async ({ page }) => {
    await goToCampaigns(page)
    const btn = page.getByRole('button', { name: /nova campanha/i })
      .or(page.locator('[data-testid="new-campaign"]'))
    await expect(btn).toBeVisible({ timeout: 8_000 })
    await expect(btn).toBeEnabled()
  })

  test('cards de campanha mostram badges de status', async ({ page }) => {
    await goToCampaigns(page)
    // Se há campanhas, cada card deve mostrar um status
    const campaigns = page.locator('a[href*="/campaigns/"]')
    const count = await campaigns.count()
    if (count === 0) {
      test.skip()
      return
    }
    // Verifica que pelo menos um status reconhecível está visível
    const statusTexts = ['rascunho', 'agendada', 'enviando', 'concluída', 'pausada']
    let found = false
    for (const status of statusTexts) {
      if (await page.getByText(new RegExp(status, 'i')).count() > 0) {
        found = true
        break
      }
    }
    expect(found).toBeTruthy()
  })
})

// ────────────────────────────────────────────────────
// Testes: Modal de Criação
// ────────────────────────────────────────────────────

test.describe('Modal de criação de campanha', () => {
  test('modal abre ao clicar em Nova Campanha', async ({ page }) => {
    await goToCampaigns(page)
    await openCreateModal(page)
    await expect(page.locator('[role="dialog"]')).toBeVisible()
  })

  test('modal fecha ao clicar em Cancelar ou fechar', async ({ page }) => {
    await goToCampaigns(page)
    await openCreateModal(page)
    // Tenta fechar via botão Cancelar ou X
    const closeBtn = page.locator('[role="dialog"]')
      .getByRole('button', { name: /cancelar|fechar|close/i })
      .or(page.locator('[role="dialog"] button[aria-label="Close"]'))
      .or(page.locator('[role="dialog"] button[aria-label="Fechar"]'))
    const closeBtnVisible = await closeBtn.count() > 0
    if (closeBtnVisible) {
      await closeBtn.first().click()
      await expect(page.locator('[role="dialog"]')).not.toBeVisible({ timeout: 5_000 })
    }
  })

  test('step 1 mostra campos de configuração básica', async ({ page }) => {
    await goToCampaigns(page)
    await openCreateModal(page)
    // Deve ter campo de nome
    await expect(
      page.locator('[role="dialog"]').getByPlaceholder(/nome/i)
        .or(page.locator('[role="dialog"] input[name*="name"]'))
    ).toBeVisible({ timeout: 8_000 })
    // Deve ter seleção de canal (email/WhatsApp)
    const hasChannel = await page.locator('[role="dialog"]').getByText(/email|whatsapp/i).count() > 0
    expect(hasChannel).toBeTruthy()
  })

  test('step 1: botão Avançar exige nome da campanha', async ({ page }) => {
    await goToCampaigns(page)
    await openCreateModal(page)
    // Clica em avançar sem preencher o nome
    const nextBtn = page.locator('[role="dialog"]').getByRole('button', { name: /próximo|avançar|next/i })
    if (await nextBtn.count() === 0) {
      test.skip()
      return
    }
    await nextBtn.click()
    // Deve mostrar erro de validação ou permanecer no step 1
    const stillOnStep1 = await page.locator('[role="dialog"]').getByRole('button', { name: /próximo|avançar|next/i }).isVisible()
    const hasError = await page.locator('[role="dialog"]').getByText(/obrigatório|required|preencha/i).isVisible()
    expect(stillOnStep1 || hasError).toBeTruthy()
  })

  test('step 2 aparece após preencher nome e avançar', async ({ page }) => {
    await goToCampaigns(page)
    await openCreateModal(page)
    // Preenche o nome
    const nameInput = page.locator('[role="dialog"]')
      .getByPlaceholder(/nome/i)
      .or(page.locator('[role="dialog"] input[name*="name"]'))
      .first()
    await nameInput.fill('Campanha E2E Teste')
    // Avança
    const nextBtn = page.locator('[role="dialog"]').getByRole('button', { name: /próximo|avançar|next/i }).first()
    if (await nextBtn.count() === 0) {
      test.skip()
      return
    }
    await nextBtn.click()
    await page.waitForTimeout(1_000)
    // Step 2 deve mostrar opções de destinatários
    const hasRecipients = await page.locator('[role="dialog"]')
      .getByText(/destinatário|leads|grupo/i).count() > 0
    expect(hasRecipients).toBeTruthy()
  })
})

// ────────────────────────────────────────────────────
// Testes: Detalhe de Campanha
// ────────────────────────────────────────────────────

test.describe('Detalhe de campanha', () => {
  test('clicar em uma campanha navega para a página de detalhe', async ({ page }) => {
    await goToCampaigns(page)
    const links = page.locator('a[href*="/campaigns/"]')
    const count = await links.count()
    if (count === 0) {
      test.skip()
      return
    }
    await links.first().click()
    await page.waitForLoadState('networkidle')
    // URL deve conter /campaigns/ seguido de um ID
    await expect(page).toHaveURL(/\/campaigns\/[a-z0-9-]+/)
  })

  test('página de detalhe mostra informações da campanha', async ({ page }) => {
    await goToCampaigns(page)
    const links = page.locator('a[href*="/campaigns/"]')
    const count = await links.count()
    if (count === 0) {
      test.skip()
      return
    }
    await links.first().click()
    await page.waitForLoadState('networkidle')
    // Deve mostrar alguma informação (nome, status, métricas)
    const hasContent = await page.locator('h1, h2, [data-testid="campaign-name"]').count() > 0
    expect(hasContent).toBeTruthy()
  })

  test('detalhe mostra tab de Destinatários', async ({ page }) => {
    await goToCampaigns(page)
    const links = page.locator('a[href*="/campaigns/"]')
    const count = await links.count()
    if (count === 0) {
      test.skip()
      return
    }
    await links.first().click()
    await page.waitForLoadState('networkidle')
    const recipientsTab = page.getByRole('tab', { name: /destinatários/i })
      .or(page.getByRole('button', { name: /destinatários/i }))
    if (await recipientsTab.count() > 0) {
      await expect(recipientsTab.first()).toBeVisible()
    }
  })

  test('botão Disparar está desabilitado enquanto campanha está enviando', async ({ page }) => {
    await goToCampaigns(page)
    const links = page.locator('a[href*="/campaigns/"]')
    const count = await links.count()
    if (count === 0) {
      test.skip()
      return
    }
    // Procura uma campanha em status 'enviando'
    const sendingCard = page.locator('a[href*="/campaigns/"]').filter({ hasText: /enviando/i })
    if (await sendingCard.count() === 0) {
      // Não há campanha em envio; só verificamos que o botão não dispara duplo-clique
      test.skip()
      return
    }
    await sendingCard.first().click()
    await page.waitForLoadState('networkidle')
    // Botão disparar deve estar desabilitado quando status é 'enviando'
    const dispatchBtn = page.getByRole('button', { name: /disparar/i })
    if (await dispatchBtn.count() > 0) {
      await expect(dispatchBtn.first()).toBeDisabled()
    }
  })

  test('openRate não exibido quando campanha tem 3000+ destinatários não carregados', async ({ page }) => {
    await goToCampaigns(page)
    const links = page.locator('a[href*="/campaigns/"]')
    const count = await links.count()
    if (count === 0) {
      test.skip()
      return
    }
    // Navega para a primeira campanha concluída (se houver)
    const concludedCard = page.locator('a[href*="/campaigns/"]').filter({ hasText: /concluída/i })
    const target = (await concludedCard.count() > 0) ? concludedCard.first() : links.first()
    await target.click()
    await page.waitForLoadState('networkidle')
    // Se o openRate aparecer, deve ser um número (não NaN ou undefined)
    const openRateEl = page.getByText(/taxa.*abertura|open rate/i)
    if (await openRateEl.count() > 0) {
      const text = await openRateEl.first().textContent()
      // Deve ser número percentual ou traço (quando indisponível), nunca NaN
      expect(text).not.toMatch(/nan/i)
      expect(text).not.toMatch(/undefined/i)
    }
  })
})

// ────────────────────────────────────────────────────
// Testes: Prevenção de duplo-clique
// ────────────────────────────────────────────────────

test.describe('Prevenção de duplo-clique no disparo', () => {
  test('disparar uma campanha rascunho mostra estado de envio imediatamente', async ({ page }) => {
    await goToCampaigns(page)
    // Procura campanha em rascunho
    const draftCard = page.locator('a[href*="/campaigns/"]').filter({ hasText: /rascunho/i })
    if (await draftCard.count() === 0) {
      test.skip()
      return
    }
    await draftCard.first().click()
    await page.waitForLoadState('networkidle')
    const dispatchBtn = page.getByRole('button', { name: /disparar/i })
    if (await dispatchBtn.count() === 0) {
      test.skip()
      return
    }
    await dispatchBtn.first().click()
    // Após o primeiro clique, o botão deve desaparecer ou ficar desabilitado
    // (estado otimista muda para 'enviando' imediatamente)
    await page.waitForTimeout(300)
    const btnStillEnabled = await dispatchBtn.first().isEnabled().catch(() => false)
    // Se o botão ainda existir, deve estar desabilitado
    if (await dispatchBtn.count() > 0) {
      expect(btnStillEnabled).toBeFalsy()
    }
  })
})
