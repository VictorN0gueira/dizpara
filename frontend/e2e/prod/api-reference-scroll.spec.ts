import { expect, test } from '@playwright/test'

// Regressão da "barra branca" (2026-10-03): ao selecionar um recurso/endpoint na aba Referência de /api, a JANELA inteira rolava
// ~60 px (o cabeçalho do app sumia do topo e aparecia uma faixa branca embaixo). Causa raiz: o <main> do AppLayout é o único
// contêiner rolável, mas não era `position: relative`; spans `sr-only` (position: absolute) dentro dele escapavam do recorte
// do overflow, ampliavam o documento e o `scrollIntoView` do ReferenceTab rolava a janela. Só navega: não cria nem altera nada.
//
// Rodar: pnpm exec playwright test --project=prod --no-deps e2e/prod/api-reference-scroll.spec.ts

test.use({ viewport: { width: 1920, height: 1000 } })

async function expectWindowDidNotScroll(page: import('@playwright/test').Page, etapa: string) {
  await page.waitForTimeout(1500) // scroll suave do ReferenceTab termina
  const { scrollY, docHeight, innerHeight } = await page.evaluate(() => ({
    scrollY: window.scrollY,
    docHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }))
  expect(scrollY, `${etapa}: a janela não pode rolar (só o <main>)`).toBe(0)
  expect(docHeight, `${etapa}: o documento não pode ser mais alto que a tela`).toBeLessThanOrEqual(innerHeight)
  // o cabeçalho do APP (barra superior, fora do <main>) continua inteiro no topo. O título da página fica DENTRO do <main>, que
  // rola legitimamente ao selecionar um endpoint: não serve de medida.
  const headerTop = await page.locator('header').first().evaluate((el) => el.getBoundingClientRect().top)
  expect(headerTop, `${etapa}: o cabeçalho do app não pode sair do topo`).toBeGreaterThanOrEqual(0)
}

test('Referência: selecionar recurso e endpoint não rola a janela (sem barra branca embaixo)', async ({ page }) => {
  await page.goto('/api?aba=referencia')
  await page.getByText('Conta e limites', { exact: true }).first().waitFor({ timeout: 20_000 })
  await expectWindowDidNotScroll(page, 'ao abrir')

  await page.getByText('Conta e limites', { exact: true }).first().click()
  await expectWindowDidNotScroll(page, 'depois de selecionar o recurso')

  await page.getByText('/me', { exact: true }).first().click()
  await expectWindowDidNotScroll(page, 'depois de selecionar o endpoint GET /me')
})
