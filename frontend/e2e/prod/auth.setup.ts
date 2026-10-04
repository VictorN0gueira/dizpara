import { test as setup } from '@playwright/test'

// Projeto "setup" (ver playwright.config.ts) -- faz login real uma vez contra
// produção e salva a sessão em e2e/prod/.auth/state.json, reusada por todo
// teste do projeto "prod" via `storageState`. Sem isso, achado real (2026-10-01):
// NENHUM spec de e2e/prod/ carregava sessão nenhuma -- rodavam 100% deslogados
// contra produção, então qualquer asserção que dependesse de tela autenticada
// (lista de campanhas, templates, etc.) nunca tinha chance real de passar.
// Credenciais vêm de env vars (nunca hardcoded) -- ver Acessos/DizPara.md pro
// valor real ao rodar localmente.
const AUTH_FILE = 'e2e/prod/.auth/state.json'

setup('autentica contra producao e salva sessao', async ({ page }) => {
  const email = process.env.E2E_ADMIN_EMAIL
  const password = process.env.E2E_ADMIN_PASSWORD
  if (!email || !password) {
    throw new Error(
      'E2E_ADMIN_EMAIL/E2E_ADMIN_PASSWORD ausentes -- defina no ambiente antes de rodar pnpm test:e2e:prod (ver Acessos/DizPara.md pro valor real).',
    )
  }

  await page.goto('/auth')
  const inputs = await page.locator('input').all()
  await inputs[0].fill(email)
  await inputs[1].fill(password)
  await page.locator('button[type="submit"]').click()
  await page.waitForURL(/\/dashboard|\/campaigns|\/leads/, { timeout: 15_000 })

  // Re-aceite de termos (TERMS_VERSION nova): o TermsGate é um modal bloqueante
  // (position fixed, z-index 9999) que cobre o app inteiro até o aceite — sem este
  // passo, o 1º login depois de publicar uma versão nova faria TODO spec falhar com
  // "element intercepts pointer events". Só age se o modal aparecer; é a mesma conta
  // de teste de sempre (Admin da org "DizPara Admin"), e o aceite fica registrado
  // normalmente em terms_acceptances pela RPC record_terms_acceptance.
  const gateTitle = page.locator('#terms-gate-title')
  const gateShown = await gateTitle.waitFor({ state: 'visible', timeout: 8_000 }).then(() => true, () => false)
  if (gateShown) {
    await page.getByRole('button', { name: /Li e concordo/ }).click()
    await page.getByRole('button', { name: /Aceitar e entrar na plataforma/ }).click()
    await gateTitle.waitFor({ state: 'hidden', timeout: 20_000 })
  }

  // Achado real (2026-10-01): o banner "Cookies & privacidade"
  // (CookieNotice.tsx) cobre a faixa inferior esquerda da tela até o usuário
  // escolher -- em telas com pouca altura/poucos itens (ex: lista de
  // campanhas de teste com só 3 linhas), ele sobrepõe o 1º item clicável e
  // quebra qualquer teste que tente clicar ali, com "element is not visible"
  // sem nenhuma pista óbvia da causa real. 'denied' (não 'granted') é
  // intencional: testes automatizados não devem carregar Google Analytics
  // de verdade. Setado ANTES de salvar o storageState, então todo teste do
  // projeto "prod" já herda a escolha -- sem precisar fechar o banner em
  // cada spec individualmente.
  await page.evaluate(() => localStorage.setItem('cookie-consent-v2', 'denied'))

  await page.context().storageState({ path: AUTH_FILE })
})
