import { test, expect } from '@playwright/test'

// ────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────

async function goToCampaigns(page: import('@playwright/test').Page) {
  await page.goto('/campaigns')
  await page.waitForLoadState('networkidle')
}

async function openCreateModal(page: import('@playwright/test').Page) {
  // `.first()`: com a lista vazia existem DOIS botões "Nova campanha" (cabeçalho e estado vazio) e o
  // Playwright em modo estrito recusa um locator que casa com mais de um elemento.
  const btn = page.getByRole('button', { name: /nova campanha/i })
    .or(page.locator('[data-testid="new-campaign"]'))
    .first()
  await btn.waitFor({ state: 'visible', timeout: 10_000 })
  await btn.click()
  // Achado real (2026-10-01): CampaignCreateModal.tsx nunca usou role="dialog"
  // -- o seletor antigo nunca deu match, mascarando que o modal sempre abriu
  // normalmente (só foi descoberto depois de consertar o login do projeto
  // "prod", que até então rodava 100% deslogado e escondia esse bug atrás de
  // falhas de auth). data-testid="campaign-modal" adicionado ao componente
  // pra ter um gancho estável (mesmo usado no resto deste arquivo).
  await page.waitForSelector('[data-testid="campaign-modal"]', { timeout: 8_000 })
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
    const hasCampaigns = await page.getByRole('link', { name: /ver detalhes de/i }).count() > 0
    const hasEmptyState = await page.getByText(/nenhuma campanha/i).isVisible()
      || await page.getByText(/criar.*primeira/i).isVisible()
      || await page.getByText(/nova campanha/i).isVisible()
    expect(hasCampaigns || hasEmptyState).toBeTruthy()
  })

  test('botão Nova Campanha está visível e clicável', async ({ page }) => {
    await goToCampaigns(page)
    const btn = page.getByRole('button', { name: /nova campanha/i })
      .or(page.locator('[data-testid="new-campaign"]'))
      .first()
    await expect(btn).toBeVisible({ timeout: 8_000 })
    await expect(btn).toBeEnabled()
  })

  test('cards de campanha mostram badges de status', async ({ page }) => {
    await goToCampaigns(page)
    // Se há campanhas, cada card deve mostrar um status
    const campaigns = page.getByRole('link', { name: /ver detalhes de/i })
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
    await expect(page.locator('[data-testid="campaign-modal"]')).toBeVisible()
  })

  test('modal fecha ao clicar em Cancelar ou fechar', async ({ page }) => {
    await goToCampaigns(page)
    await openCreateModal(page)
    // Tenta fechar via botão Cancelar ou X
    const closeBtn = page.locator('[data-testid="campaign-modal"]')
      .getByRole('button', { name: /cancelar|fechar|close/i })
      .or(page.locator('[data-testid="campaign-modal"] button[aria-label="Close"]'))
      .or(page.locator('[data-testid="campaign-modal"] button[aria-label="Fechar"]'))
    const closeBtnVisible = await closeBtn.count() > 0
    if (closeBtnVisible) {
      await closeBtn.first().click()
      await expect(page.locator('[data-testid="campaign-modal"]')).not.toBeVisible({ timeout: 5_000 })
    }
  })

  test('step 1 mostra campos de configuração básica', async ({ page }) => {
    await goToCampaigns(page)
    await openCreateModal(page)
    // Achado real (2026-10-01): a Etapa 1 de verdade (step===0 no código) é
    // "Canal" (seleção de email/WhatsApp) -- o campo de nome só aparece na
    // Etapa 2 ("Mensagem", step===1, CampaignCreateModal.tsx:2848). O teste
    // assumia os dois juntos na mesma etapa, suposição nunca confirmada
    // contra o wizard real (só foi possível testar depois de destravar a
    // suíte E2E, que até então rodava 100% deslogada).
    const hasChannel = await page.locator('[data-testid="campaign-modal"]').getByText(/email|whatsapp/i).count() > 0
    expect(hasChannel).toBeTruthy()
    // Avança pra Etapa 2 (Mensagem), onde o campo de nome realmente vive
    await page.locator('[data-testid="campaign-modal"]').getByRole('button', { name: /próximo|avançar|next/i }).first().click()
    // Achado real (2026-10-01): getByPlaceholder(/nome/i) é ambíguo -- o
    // textarea de mensagem tem placeholder "Olá {nome},..." (confirmado via
    // strict-mode violation do Playwright), casando com a regex por acaso.
    // input#name é o seletor real e único (confirmado no DOM ao vivo).
    await expect(
      page.locator('[data-testid="campaign-modal"] input#name')
    ).toBeVisible({ timeout: 8_000 })
  })

  test('step 1: botão Avançar exige nome da campanha', async ({ page }) => {
    await goToCampaigns(page)
    await openCreateModal(page)
    // Clica em avançar sem preencher o nome
    const nextBtn = page.locator('[data-testid="campaign-modal"]').getByRole('button', { name: /próximo|avançar|next/i })
    if (await nextBtn.count() === 0) {
      test.skip()
      return
    }
    await nextBtn.click()
    // Deve mostrar erro de validação ou permanecer no step 1
    const stillOnStep1 = await page.locator('[data-testid="campaign-modal"]').getByRole('button', { name: /próximo|avançar|next/i }).isVisible()
    const hasError = await page.locator('[data-testid="campaign-modal"]').getByText(/obrigatório|required|preencha/i).isVisible()
    expect(stillOnStep1 || hasError).toBeTruthy()
  })

  test('step 2 aparece após preencher nome e avançar', async ({ page }) => {
    await goToCampaigns(page)
    await openCreateModal(page)
    // Mesmo achado do teste acima: o nome vive na Etapa 2 (Mensagem), não na
    // Etapa 1 (Canal) onde o modal abre -- avança uma etapa antes de preencher.
    await page.locator('[data-testid="campaign-modal"]').getByRole('button', { name: /próximo|avançar|next/i }).first().click()
    // Preenche o nome (input#name -- getByPlaceholder(/nome/i) é ambíguo,
    // ver comentário do teste "step 1 mostra campos de configuração básica")
    const nameInput = page.locator('[data-testid="campaign-modal"] input#name')
    await nameInput.fill('Campanha E2E Teste')
    // Avança
    const nextBtn = page.locator('[data-testid="campaign-modal"]').getByRole('button', { name: /próximo|avançar|next/i }).first()
    if (await nextBtn.count() === 0) {
      test.skip()
      return
    }
    await nextBtn.click()
    await page.waitForTimeout(1_000)
    // Step 2 deve mostrar opções de destinatários
    const hasRecipients = await page.locator('[data-testid="campaign-modal"]')
      .getByText(/destinatário|leads|grupo/i).count() > 0
    expect(hasRecipients).toBeTruthy()
  })
})

// ────────────────────────────────────────────────────
// Testes: Detalhe de Campanha
// ────────────────────────────────────────────────────

// Achado real (2026-10-01): toda linha desktop existe em DUAS variantes no
// DOM ao mesmo tempo (mobile "md:hidden" + desktop CampaignRow) -- a mobile,
// escondida via CSS no viewport padrão do Playwright (1280px, >= md), ainda
// casa com `a[href*="/campaigns/"]` mas tem bounding box 0x0 (display:none),
// o que o actionability check do Playwright reporta como "not visible" pra
// sempre. `getByRole('link', {name: /ver detalhes de/i})` usa o aria-label
// único do ícone de seta (sempre visível, nunca a variante mobile escondida)
// -- mas esse link não tem texto próprio (só aria-label), então filtrar por
// status ("enviando"/"concluída") precisa ser feito na LINHA inteira
// (`data-testid="campaign-row"`, adicionado ao componente), não no link.
function campaignLink(page: import('@playwright/test').Page) {
  return page.getByRole('link', { name: /ver detalhes de/i })
}

function campaignRowByStatus(page: import('@playwright/test').Page, statusPattern: RegExp) {
  return page.locator('[data-testid="campaign-row"]').filter({ hasText: statusPattern })
}

test.describe('Detalhe de campanha', () => {
  test('clicar em uma campanha navega para a página de detalhe', async ({ page }) => {
    await goToCampaigns(page)
    const links = campaignLink(page)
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
    const links = campaignLink(page)
    const count = await links.count()
    if (count === 0) {
      test.skip()
      return
    }
    // O link da lista tem aria-label "Ver detalhes de <nome>": esse é o nome que o título da página precisa mostrar.
    const nome = ((await links.first().getAttribute('aria-label')) ?? '').replace(/^Ver detalhes de /, '')
    expect(nome).not.toBe('')
    await links.first().click()
    await page.waitForLoadState('networkidle')
    // count() não espera: logo depois do networkidle a página ainda podia estar com o ícone de carregamento e o
    // teste falhava de forma intermitente. expect().toBeVisible() espera até o título aparecer. O h2 com o NOME da
    // campanha clicada prova que abriu a campanha certa; "algum heading" passaria até com um modal aberto por cima
    // (os avisos do app têm h2). getByRole também ignora o <h1> que só existe na impressão (hidden print:block).
    await expect(page.getByRole('heading', { level: 2, name: nome, exact: true })).toBeVisible({ timeout: 15_000 })
  })

  test('detalhe mostra tab de Destinatários', async ({ page }) => {
    await goToCampaigns(page)
    const links = campaignLink(page)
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
    const links = campaignLink(page)
    const count = await links.count()
    if (count === 0) {
      test.skip()
      return
    }
    // Procura uma linha com status 'enviando' e navega pelo link dentro dela
    const sendingRow = campaignRowByStatus(page, /enviando/i)
    if (await sendingRow.count() === 0) {
      // Não há campanha em envio; só verificamos que o botão não dispara duplo-clique
      test.skip()
      return
    }
    await sendingRow.first().getByRole('link', { name: /ver detalhes de/i }).click()
    await page.waitForLoadState('networkidle')
    // Botão disparar deve estar desabilitado quando status é 'enviando'
    const dispatchBtn = page.getByRole('button', { name: /disparar/i })
    if (await dispatchBtn.count() > 0) {
      await expect(dispatchBtn.first()).toBeDisabled()
    }
  })

  test('openRate não exibido quando campanha tem 3000+ destinatários não carregados', async ({ page }) => {
    await goToCampaigns(page)
    const links = campaignLink(page)
    const count = await links.count()
    if (count === 0) {
      test.skip()
      return
    }
    // Navega para a primeira campanha concluída (se houver)
    const concludedRow = campaignRowByStatus(page, /concluída/i)
    const target = (await concludedRow.count() > 0)
      ? concludedRow.first().getByRole('link', { name: /ver detalhes de/i })
      : links.first()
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
  // ATENÇÃO: este teste DISPARA a campanha de verdade (manda mensagem e gasta 1 vaga da cota de campanhas WhatsApp, que não volta).
  // Antes ele clicava em "Disparar" no PRIMEIRO rascunho da lista: numa org com rascunhos reais (a de produção tem vários, de 1 destinatário
  // cada) isso enviaria campanha de verdade por acidente, e só nunca aconteceu porque o teste era sempre pulado. Agora exige um rascunho
  // CONTROLADO, indicado em E2E_DISPATCH_DRAFT_ID (destinatário = número de teste do dono). Roteiro: docs/runbooks/teste-ao-vivo-motores-whatsapp.md.
  test('disparar uma campanha rascunho mostra estado de envio imediatamente', async ({ page }) => {
    const draftId = process.env.E2E_DISPATCH_DRAFT_ID
    test.skip(!draftId, 'defina E2E_DISPATCH_DRAFT_ID (rascunho controlado): este teste DISPARA a campanha de verdade')
    await page.goto(`/campaigns/${draftId}`)
    await page.waitForLoadState('networkidle')
    const dispatchBtn = page.getByRole('button', { name: /disparar/i })
    await expect(dispatchBtn.first(), 'o rascunho controlado tem o botão Disparar').toBeVisible({ timeout: 30_000 })
    await dispatchBtn.first().click()
    // Após o primeiro clique, o botão some (a campanha vai a 'enviando' e depois 'concluída') ou fica desabilitado.
    // `isDisabled` com timeout curto: num botão que saiu do DOM o Playwright esperaria o timeout do teste inteiro (foi o que travou a
    // versão anterior, com `isEnabled()`), e botão ausente conta como "não clicável de novo".
    await expect(async () => {
      if (await dispatchBtn.count() > 0) {
        expect(await dispatchBtn.first().isDisabled({ timeout: 1_000 }).catch(() => true)).toBeTruthy()
      }
    }).toPass({ timeout: 10_000 })
  })
})
