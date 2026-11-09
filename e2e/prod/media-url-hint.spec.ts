import { expect, test } from '@playwright/test'

// Regressão das duas superfícies que informam os limites reais da URL de mídia (2026-11-08): a mídia vinda de link externo é baixada
// pelo nosso servidor (até 10 MB, https público, sem usuário e senha, só portas 80/443), e quem configurar precisa ver isso na tela
// em vez de descobrir pelo rastro de "mídia não enviada". Só NAVEGA: abre o assistente de gatilho e fecha sem salvar, não cria nem
// altera nada.
//
// Rodar: pnpm exec playwright test --project=prod e2e/prod/media-url-hint.spec.ts

test.use({ viewport: { width: 1440, height: 900 } })

const AJUDA = /Link público do arquivo \(https, sem usuário e senha\), com até 10 MB/

test('Referência da API: a criação de automação cita a recusa de porta e credenciais na URL da mídia', async ({ page }) => {
  await page.goto('/api?aba=referencia')
  // A caixa de busca filtra a lista de rotas (o texto "Automações" também é o item do MENU LATERAL, que navegaria para outra página).
  const busca = page.getByPlaceholder(/buscar por rota/i)
  await busca.waitFor({ timeout: 20_000 })
  await busca.fill('/automations')

  // O texto fica na descrição do endpoint de criação (e na do PATCH): abre cada item "/automations" até achá-lo.
  const frase = page.getByText(/Porta diferente de 80 ou 443 e credenciais na URL também são recusadas/).first()
  const itens = page.getByText('/automations', { exact: true })
  const total = await itens.count()
  expect(total, 'a Referência lista o recurso Automações').toBeGreaterThan(0)
  let visivel = false
  for (let i = 0; i < total && !visivel; i++) {
    await itens.nth(i).click()
    visivel = await frase.isVisible().catch(() => false)
  }
  expect(visivel, 'a frase sobre porta e credenciais aparece em algum endpoint de /automations').toBe(true)
})

test('Automações: o campo de URL da mídia mostra a ajuda com os limites (assistente aberto e fechado sem salvar)', async ({ page }) => {
  await page.goto('/automations')
  await page.getByRole('button', { name: /novo gatilho/i }).first().click()
  await page.getByRole('button', { name: /próximo/i }).click() // evento (o padrão basta)
  await page.getByText('Enviar WhatsApp', { exact: true }).first().click()
  await page.getByRole('button', { name: /próximo/i }).click()
  // Etapa 3: cada ação escolhida é um acordeão (a primeira abre sozinha); "Enviar WhatsApp" começa recolhido.
  await page.getByText('Enviar WhatsApp', { exact: true }).last().click()

  await expect(page.getByText('Mídia (opcional)')).toBeVisible({ timeout: 15_000 })
  // Sem mídia escolhida a ajuda NÃO aparece (só vale quando há um tipo de arquivo)...
  await expect(page.getByText(AJUDA)).toHaveCount(0)
  // ...e aparece junto com o campo de URL assim que se escolhe um tipo.
  await page.getByText('Nenhuma', { exact: true }).first().click()
  await page.getByText('Imagem', { exact: true }).first().click()
  await expect(page.getByPlaceholder('https://.../arquivo.jpg')).toBeVisible()
  await expect(page.getByText(AJUDA)).toBeVisible()

  // Fecha sem salvar: nada foi criado.
  await page.keyboard.press('Escape')
})
