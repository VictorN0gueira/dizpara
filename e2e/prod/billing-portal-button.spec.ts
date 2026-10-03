import { expect, test } from '@playwright/test'

// Regressão do botão "Acessar portal" (2026-10-03): o handler antigo abria uma aba vazia com
// window.open('', '_blank', 'noopener,noreferrer') ANTES do fetch. Com 'noopener' o window.open devolve SEMPRE null
// (spec do HTML), então o botão caía em "Pop-up bloqueado" sem pop-up nenhum e deixava uma aba em branco.
// Agora o portal abre na MESMA aba, como o Checkout. Só navega: cria uma sessão do portal (link efêmero do Stripe) e
// NÃO clica em nada lá dentro — nenhuma assinatura, cartão ou fatura é alterada.
//
// Rodar: pnpm exec playwright test --project=prod --no-deps e2e/prod/billing-portal-button.spec.ts

// Maior que o padrão de 30 s: o teste atravessa o app, a Edge Function e a página do Stripe.
test.setTimeout(120_000)

test('Faturamento: "Acessar portal" leva ao portal do Stripe na mesma aba, sem "Pop-up bloqueado"', async ({ page, context }) => {
  const pagesBefore = context.pages().length

  await page.goto('/billing')
  const botao = page.getByRole('button', { name: /Acessar portal/ })
  await botao.waitFor({ timeout: 30_000 }) // o card só aparece com stripe_customer_id

  await botao.click()

  // Sucesso = a própria aba navega pro domínio do Stripe. Se o backend recusar, o toast de erro aparece — mas a mensagem do
  // bug antigo ("Pop-up bloqueado") NUNCA pode aparecer.
  await Promise.race([
    page.waitForURL(/stripe\.com/, { timeout: 45_000 }),
    page.getByText('Erro ao abrir portal').waitFor({ timeout: 45_000 }),
  ])

  await expect(page.getByText('Pop-up bloqueado')).toHaveCount(0)
  expect(context.pages().length, 'não pode abrir aba nova (o portal abre na mesma aba)').toBe(pagesBefore)
  await expect(page, 'esperava chegar ao portal do Stripe').toHaveURL(/stripe\.com/)
})
