import { assert, assertEquals, assertStringIncludes } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import {
  cancellationScheduledTemplate,
  paymentActionRequiredTemplate,
  paymentBlockedTemplate,
  paymentFailedTemplate,
  planChangeTemplate,
  purchaseTemplate,
  refundProcessedTemplate,
  renewalReminderTemplate,
  termsUpdateNoticeTemplate,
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

// ── Pagamento recusado POR TENTATIVA (regra do dono, 2026-10-04) ─────────────
const FAILED_BASE = { userName: 'Josiane', plan: 'inicial', graceEndDate: '2026-10-07T20:57:29+00:00' }

Deno.test('paymentFailed - 1ª tentativa sem os campos novos mantém o texto de sempre (compatível)', () => {
  const { subject, html } = paymentFailedTemplate(FAILED_BASE)
  assertStringIncludes(subject, 'Não conseguimos cobrar')
  assertStringIncludes(html, 'não foi aprovado')
})

Deno.test('paymentFailed - 1ª tentativa informa a PRÓXIMA tentativa agendada', () => {
  const { html } = paymentFailedTemplate({ ...FAILED_BASE, attemptNumber: 1, nextAttemptDate: '2026-10-05T15:55:48.000Z' })
  assertStringIncludes(html, '05 de outubro de 2026')
  assertStringIncludes(html, 'tentar cobrar de novo')
})

Deno.test('paymentFailed - todas as tentativas dizem, sem exagero, que leads e campanhas NÃO são renovados até o pagamento', () => {
  for (const attemptNumber of [1, 2, 3]) {
    const { html } = paymentFailedTemplate({ ...FAILED_BASE, attemptNumber })
    assertStringIncludes(html, 'não são renovados')
    assertEquals(html.includes('nada do novo ciclo'), false)
  }
})

Deno.test('paymentFailed - 2ª tentativa: assunto diz que a 2ª também falhou e ainda não é a última', () => {
  const { subject, html } = paymentFailedTemplate({ ...FAILED_BASE, attemptNumber: 2, nextAttemptDate: '2026-10-06T15:55:00.000Z' })
  assertStringIncludes(subject, '2ª tentativa')
  assertEquals(subject.includes('Última'), false)
  assertStringIncludes(html, '06 de outubro de 2026')
})

Deno.test('paymentFailed - ÚLTIMA tentativa: avisa o bloqueio com data e HORA (Brasília) do fim da carência', () => {
  const { subject, html } = paymentFailedTemplate({ ...FAILED_BASE, attemptNumber: 3, isLastAttempt: true })
  assertStringIncludes(subject, 'Última tentativa')
  assertStringIncludes(html, 'bloqueada')
  // 2026-10-07T20:57:29Z = 17:57 em Brasília
  assertStringIncludes(html, '07 de outubro de 2026 às 17:57')
})

Deno.test('paymentFailed - nome com HTML é escapado em todas as variantes', () => {
  for (const extra of [{}, { attemptNumber: 2 }, { attemptNumber: 3, isLastAttempt: true }]) {
    const { html } = paymentFailedTemplate({ ...FAILED_BASE, userName: '<script>x</script>', ...extra })
    assertEquals(html.includes('<script>x</script>'), false)
  }
})

// ── Conta bloqueada (4º e-mail) ──────────────────────────────────────────────
Deno.test('paymentBlocked - diz que a conta está bloqueada até o pagamento e aponta para a Cobrança', () => {
  const { subject, html } = paymentBlockedTemplate({ userName: 'Josiane', plan: 'inicial' })
  assertStringIncludes(subject, 'bloqueada')
  assertStringIncludes(html, 'bloqueado até')
  assertStringIncludes(html, 'https://dizpara.com/billing')
})

Deno.test('paymentBlocked - tranquiliza: dados preservados e acesso volta sozinho ao confirmar o pagamento', () => {
  const { html } = paymentBlockedTemplate({ userName: 'Josiane', plan: 'inicial' })
  assertStringIncludes(html, 'preservados')
  assertStringIncludes(html, 'automaticamente')
})

// Fase A3c (2026-10-04): o cliente bloqueado tem que saber o que MAIS para de funcionar (a API e os formulários
// públicos — antes só o acesso ao app era dito) e que ainda pode exportar/apagar os próprios dados (LGPD).
// Só promete o que o sistema cumpre: a API responde 403 e o formulário público responde 503.
Deno.test('paymentBlocked - avisa que a API e os formulários públicos ficam indisponíveis até o pagamento', () => {
  const { html } = paymentBlockedTemplate({ userName: 'Josiane', plan: 'inicial' })
  assertStringIncludes(html, 'API')
  assertStringIncludes(html, 'formulários públicos')
})

Deno.test('paymentBlocked - lembra que exportar ou apagar os próprios dados continua possível, com link para /conta', () => {
  const { html } = paymentBlockedTemplate({ userName: 'Josiane', plan: 'inicial' })
  assertStringIncludes(html, 'exportar ou apagar')
  assertStringIncludes(html, 'https://dizpara.com/conta')
})

Deno.test('paymentBlocked - nome com HTML é escapado', () => {
  const { html } = paymentBlockedTemplate({ userName: '<img src=x onerror=1>', plan: 'inicial' })
  assertEquals(html.includes('<img src=x onerror=1>'), false)
})

// ── "Última tentativa" já na 1ª falha (Stripe sem retentativas configuradas) ──────────────
Deno.test('paymentFailed - isLast na 1ª tentativa NÃO diz "a última tentativa também falhou" (foi a única)', () => {
  const { subject, html } = paymentFailedTemplate({ ...FAILED_BASE, attemptNumber: 1, isLastAttempt: true })
  assertEquals(html.includes('A última tentativa'), false)
  assertEquals(html.includes('também'), false)
  assertStringIncludes(html, 'não há novas tentativas')
  assertStringIncludes(html, 'bloqueada')
  assertStringIncludes(subject, 'bloqueada')
})

Deno.test('paymentFailed - sem attemptNumber e isLast: trata como 1ª (mesmo texto da única tentativa)', () => {
  const { html } = paymentFailedTemplate({ ...FAILED_BASE, isLastAttempt: true })
  assertEquals(html.includes('também'), false)
  assertStringIncludes(html, 'não há novas tentativas')
})

Deno.test('paymentFailed - isLast a partir da 2ª tentativa mantém "última tentativa ... também não foi aprovada"', () => {
  const { html } = paymentFailedTemplate({ ...FAILED_BASE, attemptNumber: 3, isLastAttempt: true })
  assertStringIncludes(html, 'última tentativa')
  assertStringIncludes(html, 'também')
})

// Aviso de mudança dos Termos/Política (seção 10): e-mail com 30 dias de antecedência. O TEXTO precisa de aprovação de advogado humano
// antes do primeiro envio real (trava: TERMS_NOTICE_TEXT_APPROVED na função send-terms-notice).
Deno.test('terms_update_notice: data de vigência em horário de Brasília, nunca "UTC"', () => {
  // 02:30 UTC de 06/11 = 23:30 de 05/11 em Brasília
  const r = termsUpdateNoticeTemplate({ userName: 'Ana', effectiveAt: '2026-11-06T02:30:00Z', changes: ['Item A'] })
  assertStringIncludes(r.html, '05 de novembro de 2026')
  assertStringIncludes(r.subject, '05/11/2026')
  assert(!/\bUTC\b/.test(r.html))
})

Deno.test('terms_update_notice: lista o que mudou e linka os textos completos e o contato', () => {
  const r = termsUpdateNoticeTemplate({ userName: 'Ana', effectiveAt: '2026-11-06T00:00:00-03:00', changes: ['Item A', 'Item B'] })
  assertStringIncludes(r.html, 'Item A')
  assertStringIncludes(r.html, 'Item B')
  assertStringIncludes(r.html, 'https://dizpara.com/termos')
  assertStringIncludes(r.html, 'https://dizpara.com/privacidade')
  assertStringIncludes(r.html, 'contato@vnone.com.br')
  assertStringIncludes(r.html, 'seção 10')
})

Deno.test('terms_update_notice: texto de mudança e nome são ESCAPADOS (sem HTML injetado)', () => {
  const r = termsUpdateNoticeTemplate({ userName: '<b>Ana</b>', effectiveAt: '2026-11-06T00:00:00-03:00', changes: ['<script>alert(1)</script>'] })
  assert(!r.html.includes('<script>'))
  assertStringIncludes(r.html, '&lt;script&gt;')
  assert(!r.html.includes('<b>Ana</b>'))
})

Deno.test('terms_update_notice: modo teste prefixa o assunto com [TESTE]', () => {
  const real = termsUpdateNoticeTemplate({ userName: 'Ana', effectiveAt: '2026-11-06T00:00:00-03:00', changes: ['x'] })
  const teste = termsUpdateNoticeTemplate({ userName: 'Ana', effectiveAt: '2026-11-06T00:00:00-03:00', changes: ['x'], isTest: true })
  assert(!real.subject.startsWith('[TESTE]'))
  assert(teste.subject.startsWith('[TESTE] '))
})

// ── Enriquecimento de leads pelo site nos e-mails de plano (cota por plano; abre em 12/11/2026) ─────────────────────────────────
const ENRICH_BEFORE = Date.parse('2026-11-11T23:59:59-03:00')
const ENRICH_OPEN = Date.parse('2026-11-12T00:00:00-03:00')

Deno.test('purchase - mostra a cota de enriquecimento do plano contratado e a data de abertura enquanto o recurso não abriu', () => {
  const { html } = purchaseTemplate({ userName: 'Ana', plan: 'inicial', currentPeriodEnd: PERIOD_END, nowMs: ENRICH_BEFORE })
  assertStringIncludes(html, 'Enriquecimento de leads pelo site')
  assertStringIncludes(html, '900 leituras/mês')
  assertStringIncludes(html, 'a partir de 12/11/2026')
})

Deno.test('purchase - depois da abertura some a data e fica só a cota', () => {
  const { html } = purchaseTemplate({ userName: 'Ana', plan: 'pro', currentPeriodEnd: PERIOD_END, nowMs: ENRICH_OPEN })
  assertStringIncludes(html, '2.600 leituras/mês')
  assert(!html.includes('a partir de 12/11/2026'))
})

Deno.test('planChange - upgrade mostra a cota nova (e a data antes da abertura)', () => {
  const before = planChangeTemplate({ userName: 'Ana', fromPlan: 'basico', toPlan: 'pro', direction: 'upgrade', currentPeriodEnd: PERIOD_END, nowMs: ENRICH_BEFORE })
  assertStringIncludes(before.html, 'enriquecimento de leads pelo site')
  assertStringIncludes(before.html, '2.600 leituras')
  assertStringIncludes(before.html, 'a partir de 12/11/2026')
  const open = planChangeTemplate({ userName: 'Ana', fromPlan: 'basico', toPlan: 'pro', direction: 'upgrade', currentPeriodEnd: PERIOD_END, nowMs: ENRICH_OPEN })
  assertStringIncludes(open.html, '2.600 leituras')
  assert(!open.html.includes('a partir de 12/11/2026'))
})

Deno.test('planChange - downgrade mostra a cota reduzida e o efeito sobre o que já foi usado no mês (recurso aberto)', () => {
  const { html } = planChangeTemplate({ userName: 'Ana', fromPlan: 'pro', toPlan: 'inicial', direction: 'downgrade', currentPeriodEnd: PERIOD_END, nowMs: ENRICH_OPEN })
  assertStringIncludes(html, '900 leituras')
  assertStringIncludes(html, 'já usado neste mês continua contando')
})

Deno.test('planChange - downgrade ANTES da abertura não fala de uso do mês (o recurso ainda não está liberado)', () => {
  const { html } = planChangeTemplate({ userName: 'Ana', fromPlan: 'business', toPlan: 'basico', direction: 'downgrade', currentPeriodEnd: PERIOD_END, nowMs: ENRICH_BEFORE })
  assertStringIncludes(html, '400 leituras')
  assertStringIncludes(html, 'a partir de 12/11/2026')
  assert(!html.includes('já usado neste mês'))
})
