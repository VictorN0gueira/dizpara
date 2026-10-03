import { assert, assertEquals, assertStringIncludes } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import {
  cancellationScheduledTemplate,
  paymentActionRequiredTemplate,
  paymentFailedTemplate,
  refundProcessedTemplate,
  renewalReminderTemplate,
} from './transactional-templates.ts'

// 2026-10-04 16:54 UTC = 13:54 em Brasília (renovação real da primeira cliente).
const PERIOD_END = '2026-10-04T16:54:34+00:00'

function reminder(daysUntil: number, priceLabel?: string) {
  return renewalReminderTemplate({ userName: 'Josiane', plan: 'inicial', currentPeriodEnd: PERIOD_END, daysUntil, priceLabel })
}

// ── Lembrete de renovação ────────────────────────────────────────────────────
Deno.test('renewalReminder - 7 dias: "em 7 dias", data em pt-BR e plano com rótulo de exibição', () => {
  const { subject, html } = reminder(7, 'R$ 147,00/mês')
  assertStringIncludes(subject, 'renova em 7 dias')
  assertStringIncludes(subject, '04 de outubro de 2026')
  assertStringIncludes(html, 'Plano Starter · R$ 147,00/mês') // nunca o nome interno "inicial"
  assert(!html.includes('inicial'))
})

Deno.test('renewalReminder - 1 dia vira "amanhã" e 0 vira "hoje"', () => {
  assertStringIncludes(reminder(1).subject, 'renova amanhã')
  assertStringIncludes(reminder(0).subject, 'renova hoje')
})

Deno.test('renewalReminder - sem priceLabel NÃO mostra valor (nunca cai no R$187 de venda)', () => {
  const { html } = reminder(7)
  assert(!html.includes('R$'))
  assert(!html.includes('187'))
  assertStringIncludes(html, 'Plano Starter')
})

Deno.test('renewalReminder - explica como cancelar ANTES da cobrança e que o portal mantém o acesso', () => {
  const { html } = reminder(7, 'R$ 147,00/mês')
  assertStringIncludes(html, 'Portal de cobrança')
  assertStringIncludes(html, 'mantém o acesso até 04 de outubro de 2026')
  // o prazo é "antes da cobrança" (que acontece na data), não "antes do dia": quem recebe o aviso
  // de 1 dia ainda pode cancelar até a hora da cobrança
  assertStringIncludes(html, 'Cancele antes da cobrança de 04 de outubro de 2026')
  assertStringIncludes(html, 'https://dizpara.com/billing')
})

Deno.test('renewalReminder - escapa HTML do nome do usuário', () => {
  const { html } = renewalReminderTemplate({ userName: '<script>x</script>', plan: 'pro', currentPeriodEnd: PERIOD_END, daysUntil: 7 })
  assert(!html.includes('<script>x</script>'))
  assertStringIncludes(html, '&lt;script&gt;')
})

Deno.test('renewalReminder - urgência (<=1 dia) usa o accent âmbar; 7 dias usa o azul', () => {
  assertStringIncludes(reminder(1).html, '#f59e0b')
  assert(!reminder(7).html.includes('#f59e0b'))
})

// ── Pagamento recusado / ação necessária ─────────────────────────────────────
Deno.test('paymentFailed - informa até quando o acesso continua e para onde ir atualizar o cartão', () => {
  const { subject, html } = paymentFailedTemplate({ userName: 'Josiane', plan: 'inicial', graceEndDate: '2026-10-07T16:54:34+00:00' })
  assertStringIncludes(subject, 'Não conseguimos cobrar')
  assertStringIncludes(html, '07 de outubro de 2026')
  assertStringIncludes(html, 'https://dizpara.com/billing')
})

Deno.test('paymentActionRequired - usa o link do Stripe só se for https E de *.stripe.com; senão cai em /billing', () => {
  const ok = paymentActionRequiredTemplate({ userName: 'A', plan: 'pro', actionUrl: 'https://invoice.stripe.com/i/acct_x/test_123' })
  assertStringIncludes(ok.html, 'href="https://invoice.stripe.com/i/acct_x/test_123"')
  assertStringIncludes(ok.html, 'Confirmar pagamento')

  for (const bad of [
    'javascript:alert(1)',
    'http://invoice.stripe.com/x',          // http
    'https://evil.example/phish',            // host fora da allowlist
    'https://invoice.stripe.com.evil.example/x', // sufixo enganoso
    'https://evilstripe.com/x',              // termina em "stripe.com" mas não é subdomínio
  ]) {
    const r = paymentActionRequiredTemplate({ userName: 'A', plan: 'pro', actionUrl: bad })
    assert(!r.html.includes(bad), `url insegura vazou: ${bad}`)
    assertStringIncludes(r.html, 'href="https://dizpara.com/billing"')
  }
  const semUrl = paymentActionRequiredTemplate({ userName: 'A', plan: 'pro' })
  assertStringIncludes(semUrl.html, 'href="https://dizpara.com/billing"')
})

Deno.test('paymentActionRequired - aspas na URL não fecham o atributo href (sem injeção de onmouseover)', () => {
  const r = paymentActionRequiredTemplate({
    userName: 'A', plan: 'pro',
    actionUrl: 'https://invoice.stripe.com/x" onmouseover="alert(1)" data-x="',
  })
  assert(!r.html.includes('onmouseover="'), 'atributo injetado')
  assert(!r.html.includes('" onmouseover'))
})

Deno.test('renewalReminder - nunca promete que "Cancelar plano" encerra de imediato pra todos (reincidente só agenda)', () => {
  const { html } = reminder(7, 'R$ 147,00/mês')
  assertStringIncludes(html, 'ou agenda o encerramento')
  assert(!html.includes('no cartão cadastrado'))
})

// ── Cancelamento agendado / reembolso ────────────────────────────────────────
Deno.test('cancellationScheduled - diz a data de fim do acesso, que não há nova cobrança e como reativar', () => {
  const { subject, html } = cancellationScheduledTemplate({ userName: 'Josiane', plan: 'inicial', accessUntil: PERIOD_END })
  assertStringIncludes(subject, '04 de outubro de 2026')
  assertStringIncludes(html, 'Nenhuma nova cobrança')
  assertStringIncludes(html, 'Reativar assinatura')
})

Deno.test('refundProcessed - total x parcial e valor em pt-BR', () => {
  const total = refundProcessedTemplate({ userName: 'A', amountBrl: 147, partial: false })
  assertEquals(total.subject, 'Reembolso total processado — DizPara')
  assertStringIncludes(total.html, 'R$ 147,00')

  const parcial = refundProcessedTemplate({ userName: 'A', amountBrl: 1234.5, partial: true })
  assertStringIncludes(parcial.subject, 'parcial')
  assertStringIncludes(parcial.html, 'R$ 1.234,50')
})
