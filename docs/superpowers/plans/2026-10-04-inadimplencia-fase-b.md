# Inadimplência, Fase B: "Pagar agora" e compra de plano durante o atraso

> Para quem executar: siga as tarefas na ordem, com teste primeiro (RED, depois GREEN). Spec: `docs/superpowers/specs/2026-10-04-inadimplencia-ciclo-congelado-design.md` (seções D e E).

**Meta:** quem está em atraso consegue pagar na hora e, se quiser, escolher outro plano com cartão novo, e o plano novo vale imediatamente.
**Prazo:** no ar antes de **2026-10-07 20:57 UTC** (fim da carência da Josiane). Sem isso, quem já gastou as tentativas do Stripe não tem como pagar.
**Stack:** Edge Functions Deno (Stripe SDK `stripe@17`, client fixado em `2024-11-20.acacia`), Supabase, React + Vite.

## Fatos verificados que sustentam o plano
- `create-checkout-session/index.ts:152-160` recusa nova assinatura quando o status é `active`, `past_due`, `trialing` ou `incomplete`. Para `past_due` isso é o que impede o plano novo.
- `Billing.tsx:1033-1037` (`hasActiveSub`) inclui `past_due`, então a tela chama `changePlan` e o servidor responde 400 depois da carência.
- `activateSubscriptionFromCheckoutSession` (`stripe-webhook/index.ts:479`) faz `upsert` por `org_id`: a linha da org passa a apontar para a assinatura nova. Por isso o `customer.subscription.deleted` da antiga, que busca por `stripe_subscription_id`, não acha linha e não rebaixa a org.
- `invoices.pay` cobra no método padrão do cliente. O portal de cobrança, ao trocar o cartão, atualiza o método padrão.
- O webhook corrigido já trata `invoice.payment_succeeded` (status `active`, carência limpa, `reset_org_cycle_after_payment`): "Pagar agora" só precisa disparar a cobrança.

## Tarefa 1: erros de pagamento em português (módulo puro)
**Arquivos:** criar `supabase/functions/_shared/payment-errors.ts` e `payment-errors.test.ts`.
**Contrato:** `describePaymentFailure(err: unknown): { status: number; message: string; actionUrl?: string }`.
- `card_declined` com `decline_code` `insufficient_funds`, `expired_card`, `incorrect_cvc`, `invalid_account`, `do_not_honor`, `lost_card`/`stolen_card`, outro: mensagens distintas e acionáveis, status 402.
- `authentication_required` / `invoice_payment_intent_requires_action`: status 402, mensagem de autenticação com o banco e `actionUrl` (só `https` em `*.stripe.com`).
- Erro de rede/desconhecido: 502 com mensagem genérica, sem vazar texto interno.
**Testes (RED primeiro):** um por código acima, mais "nunca devolve a mensagem crua do Stripe" e "actionUrl fora de stripe.com é descartada".

## Tarefa 2: Edge Function `retry-invoice-payment` ("Pagar agora")
**Arquivo:** criar `supabase/functions/retry-invoice-payment/index.ts` (molde: `create-portal-session`).
**Regras, nesta ordem:** CORS, JWT do usuário, rate limit `payment:<uid>` (10/min, como o checkout), papel owner/admin, `can_access_billing`; assinatura da org com `stripe_subscription_id` real (`sub_`, nunca `admin_*`) e status `past_due` ou `unpaid`; busca a última fatura da assinatura, exige `status === 'open'`; `stripe.invoices.pay(id)`; erro passa por `describePaymentFailure`. Sem corpo de entrada: tudo vem do JWT (nada para adulterar).
**Resposta:** `{ ok: true }` quando `paid`; `{ error, action_url? }` com o status do módulo da Tarefa 1.
**Verificação:** `deno check`; chamada real como usuário da org de teste (sem assinatura Stripe) tem que dar 400 claro; chamada sem JWT dá 401. **Não** chamar com a Josiane (geraria a 2ª tentativa e o e-mail antes da hora).

## Tarefa 3: guard do checkout aceita `past_due`
**Arquivos:** criar `supabase/functions/_shared/checkout-guard.ts` e `.test.ts`; editar `create-checkout-session/index.ts` (linhas 152-160).
**Contrato:** `blocksNewSubscription(sub: { stripe_subscription_id?: string|null; status?: string|null } | null): boolean`. Bloqueia `active`, `trialing`, `incomplete` com assinatura Stripe real; **não bloqueia** `past_due`, `unpaid`, `canceled`, `paused`, sentinelas `admin_*`, nem org sem assinatura.
**Testes:** uma linha por status e por sentinela.

## Tarefa 4: webhook, plano novo substitui a assinatura em atraso
**Arquivos:** criar `supabase/functions/_shared/subscription-replace.ts` e `.test.ts`; editar `activateSubscriptionFromCheckoutSession` em `stripe-webhook/index.ts`.
**Contrato (puro, implementado):** `planReplacement(prev: { status } | null): { resetCycle: boolean }` e `planRetirement(customerSubs, newId): { cancelNow: string[]; cancelAtPeriodEnd: string[] }`. A decisão de cancelar vem da LISTA DO STRIPE para o customer (nunca da linha do banco: na reentrega do evento a linha já aponta para a nova), com guarda `cus_` obrigatória.
- `cancelNow`: `past_due`, `unpaid` e `incomplete` (ids `sub_*`, diferentes da nova). Anula as faturas abertas (melhor esforço; se falhar, desliga a cobrança automática) e cancela com `invoice_now:false, prorate:false`.
- `cancelAtPeriodEnd`: `active`/`trialing` ainda não agendadas: duplicata JÁ PAGA (o cliente abriu o Checkout em atraso, pagou a antiga e concluiu o Checkout). Encerra ao fim do período pago e registra um `warning` no painel; sem reembolso automático.
- Também no webhook: downgrade por troca de plano aplica `disableExcess*`; `create-checkout-session` expira as sessões de assinatura abertas do customer.
- (Texto original do plano, superado:) `cancelSubscriptionId`: o ID antigo quando `prev.status` é `past_due` ou `unpaid`, o ID é Stripe real (`sub_`) e difere do novo; senão `null`.
- `resetCycle`: `true` quando `prev.status` está no conjunto congelado (`past_due`, `unpaid`, `incomplete`, `incomplete_expired`, `paused`, `canceling`, `canceled`); `false` para primeira compra e `trialing`.
**No handler:** ler a linha anterior ANTES do `upsert`; depois do `upsert` e do update da org, se `resetCycle` chamar `reset_org_cycle_after_payment` (erro → 500, como na renovação); se `cancelSubscriptionId`, anular a fatura aberta mais recente da antiga (`invoices.voidInvoice`) e cancelar a assinatura (`subscriptions.cancel(id, { invoice_now: false, prorate: false })`), tudo em try/catch com log (falhar não pode derrubar a ativação do plano novo).
**Testes:** uma linha por status, e "primeira compra não zera o ciclo".

## Tarefa 5: frontend
**Arquivo:** `src/features/billing/Billing.tsx`.
- `hasActiveSub` (linha 1037): tirar `past_due`. Efeito: quem está em atraso vê "Assinar" em todos os planos e cai em `redirectToCheckout`.
- Helper `retryInvoicePayment(setLoading)` ao lado de `changePlan` (mesmo padrão: `setLoading` síncrono, toast, `fetch` para `retry-invoice-payment`).
- Faixa de "Pagamento pendente" para `status === 'past_due'` (dentro e fora da carência) com botão **Pagar agora** e a dica de atualizar o cartão no portal antes.
**Verificação:** `pnpm build` limpo, `pnpm test`; captura de tela com a org de teste em `past_due` dentro da carência por poucos minutos (reverter em seguida).

## Tarefa 6: deploy e prova
**Ordem:** `_shared` novos + `retry-invoice-payment` → `create-checkout-session` → `stripe-webhook` → frontend (build manual no Easypanel; conferir por string literal no chunk publicado).
**Prova:** `md5` de cada arquivo, boot-health das funções antes/depois sem regressão, e o caminho feliz só roda num pagamento real: registrar isso honestamente.

## Fora desta fase
Link de Cobrança na `SuspendedScreen` (a suspensão total é aos 14 dias do fim da carência; exige exceção de rota no `AppLayout`), Fase A3 (portão no banco e guardas das Edge Functions) e Fase C (reconciliação).
