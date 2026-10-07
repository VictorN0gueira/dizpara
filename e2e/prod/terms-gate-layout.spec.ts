import { test, expect } from '@playwright/test'

// O modal de re-aceite dos termos (TermsGate) é BLOQUEANTE: o body fica com overflow:hidden e o overlay é position:fixed. Em 2026-10-05
// um card mais alto que a janela deixava o botão "Aceitar" (e as saídas) fora da tela, sem rolagem — o usuário ficava trancado fora do app.
// O jsdom não tem layout, então só um navegador de verdade pega isso (por isso este spec, além do TermsGate.test.tsx).
//
// Não grava nada na conta: a resposta do get_my_org_context é interceptada e a versão aceita é trocada por uma ANTIGA só no navegador do
// teste, o que faz o modal abrir sem nenhum aceite real. Nada aqui clica em "Aceitar".
const OLD_ACCEPTED_VERSION = '2026-09-accept'

const VIEWPORTS = [
  { name: 'celular 375x667', width: 375, height: 667 },
  { name: 'celular pequeno 360x640', width: 360, height: 640 },
  { name: 'laptop com barra de favoritos 1366x600', width: 1366, height: 600 },
]

for (const vp of VIEWPORTS) {
  test(`TermsGate: aceitar e sair continuam alcançáveis em ${vp.name}`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height })

    await page.route('**/rpc/get_my_org_context', async route => {
      const response = await route.fetch()
      const body = await response.json() as { profile?: Record<string, unknown> | null }
      if (body?.profile) body.profile.terms_version = OLD_ACCEPTED_VERSION
      await route.fulfill({ response, json: body })
    })

    await page.goto('/dashboard')
    await expect(page.locator('#terms-gate-title')).toBeVisible({ timeout: 20_000 })

    const aceitar = page.getByRole('button', { name: /Aceitar e entrar na plataforma/ })
    const sair = page.getByRole('button', { name: /Sair da conta/ })

    // O overlay rola: leva cada controle até a área visível e confere que ele de fato ficou dentro da janela.
    await aceitar.scrollIntoViewIfNeeded()
    await expect(aceitar).toBeInViewport()
    await sair.scrollIntoViewIfNeeded()
    await expect(sair).toBeInViewport()

    // Pior caso: lista de "O que mudou" EXPANDIDA ("Ver todas as mudanças"). O modal fica mais alto, mas continua rolando até o fim.
    await page.getByRole('button', { name: /Ver todas as mudanças/ }).click()
    await expect(page.getByRole('button', { name: /Mostrar menos/ })).toBeVisible()
    await aceitar.scrollIntoViewIfNeeded()
    await expect(aceitar).toBeInViewport()
    await sair.scrollIntoViewIfNeeded()
    await expect(sair).toBeInViewport()
  })
}
