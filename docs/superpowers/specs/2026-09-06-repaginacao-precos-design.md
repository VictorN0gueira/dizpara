# Repaginação de Preços — Design

## Contexto

Análise de custo/margem (Google Places API a US$0,04/combo, IA via `gpt-4o-mini` praticamente irrelevante, WhatsApp self-hosted sem custo por mensagem, infra fixa de R$126,67/mês) mostrou que o plano Pro tinha uma distorção real: cobrava R$0,267/lead contra R$0,335-0,367/lead dos planos mais baratos — ou seja, o plano mais caro tinha o pior custo-por-lead do sistema, com margem de apenas 15% no pior cenário de uso.

O usuário, avisado do risco de espantar o público-alvo (MEI/pequeno negócio/PME), decidiu conscientemente seguir com um reposicionamento agressivo em todos os planos (não só corrigir o Pro), visando ~45% de margem bruta mesmo no pior caso de uso. Cotas de recursos (leads/mês, WhatsApp, e-mail, etc.) **não mudam** — só o valor cobrado.

**Decisão explícita do usuário:** já existe 1 cliente pagante real (org "Josiane", plano Starter, assinatura Stripe criada há 2 dias). Ele **não pode**, sob nenhuma circunstância, ser cobrado no valor novo nesta mudança — o valor novo vale só para novos assinantes e para quem, a partir de agora, decidir mudar de plano ativamente.

## Investigação prévia (mapeamento completo, 4 agentes em paralelo, só leitura)

**Mecanismo de proteção do cliente existente — confirmado empiricamente, não assumido:**
- `supabase/functions/change-plan/index.ts:177` é a ÚNICA linha em todo o repositório capaz de trocar o Price ID de uma assinatura Stripe já ativa (via `stripe.subscriptions.update(...)`). Só dispara por clique explícito do usuário/admin na tela de Billing.
- `stripe-webhook/index.ts` é 100% passivo em relação a Price ID: em toda renovação (`invoice.payment_succeeded`) ou atualização (`customer.subscription.updated`), ele só LÊ `sub.items.data[0].price.id` e espelha o plano no Postgres — nunca escreve de volta no Stripe.
- `admin-actions/index.ts` bloqueia deliberadamente (409) qualquer tentativa de mudar `organizations.plan` manualmente quando há assinatura Stripe real — reforça que o Stripe é a fonte da verdade e o app nunca a sobrescreve sozinho.
- **Conclusão:** trocar quais Price IDs `Billing.tsx` oferece para *novos* checkouts não afeta nenhuma assinatura já existente. A org Josiane continua sendo cobrada em `price_1Tl9ZrDEIM6JilOtK8jbYxBG` (R$147/mês) indefinidamente, contanto que esse Price ID permaneça nas allowlists (nunca seja removido).

**Padrão já estabelecido no projeto para repaginação de preço** (confirmado em `stripe-prices.ts`, que já tem Price IDs históricos de v1 a v5 comentados com o preço da época): criar Price IDs **novos** no Stripe, manter os antigos para sempre nas allowlists. Este design segue exatamente esse padrão já validado 4 vezes.

**Confirmado que a mudança não toca no banco de dados:** `plan_resource_limit()` (definição viva verificada via `pg_get_functiondef`) só retorna contagem de recursos, nunca valor em R$. Nenhuma tabela/coluna/função/trigger em todo o schema `public` hardcoda preço de plano — confirmado por 3 buscas independentes (nome de tabela, nome de coluna, corpo de todas as 415 funções).

## Valores finais (aprovados pelo usuário)

### Planos de assinatura

| Plano | Mensal atual | Mensal novo | Anual atual (equiv./mês · total) | Anual novo (equiv./mês · total) |
|---|---|---|---|---|
| Básico | R$67 | **R$87** | R$60 · R$724 | **R$78 · R$936** |
| Starter (inicial) | R$147 | **R$187** | R$132 · R$1.588 | **R$168 · R$2.016** |
| Pro | R$347 | **R$547** | R$312 · R$3.748 | **R$492 · R$5.904** |
| Business | Sob consulta | *sem mudança* | — | — |

Desconto anual mantido em ~10% (mesma lógica de hoje) — o selo "-10%" (texto estático em Billing.tsx e Landing.tsx) continua correto, não precisa de edição de texto.

### Top-ups avulsos (compra única, `mode: 'payment'`)

| Pacote | Atual | Novo |
|---|---|---|
| Leads 150 | R$55 | **R$65** |
| Leads 350 | R$125 | **R$145** |
| Leads 700 | R$240 | **R$290** |
| IA 100 créditos | R$29 | **R$35** |
| IA 500 créditos | R$99 | **R$119** |
| IA 2.000 créditos | R$279 | **R$329** |
| WhatsApp 10/25/60 campanhas | R$18/40/90 | *sem mudança (fora do pedido)* |

Cálculo dos leads: mesma fórmula de custo real (Google Places US$0,04/combo) e margem-alvo (~45%) aplicada aos planos. Cálculo da IA: custo de IA é irrelevante (centavos), reajuste é só de posicionamento (~20%) frente aos novos preços de plano.

### Cotas de recursos — **nenhuma muda**

Confirmado que `PLAN_LIMITS` (leads/mês: 200/450/1.300/15.000) e todos os demais `*_LIMITS` de `OrgContext.tsx`, e o `plan_resource_limit()` do banco, continuam exatamente como estão.

## O que precisa mudar (mapeamento exaustivo)

### 1. Stripe (ação externa, primeiro passo obrigatório)

Criar **12 Price objects novos** no total, na mesma moeda/produto dos atuais:
- 6 de assinatura (mensal + anual × Básico/Starter/Pro)
- 6 de top-up avulso (Leads 150/350/700 + IA 100/500/2000 — mesmo produto de cada, `mode: 'payment'`)

Anotar todos os Price IDs novos — tudo abaixo depende deles.

### 2. Roteamento de preço no backend (adicionar o novo, nunca remover o antigo)

- `supabase/functions/_shared/stripe-prices.ts` — `SUBSCRIPTION_PRICES`: adicionar os 6 IDs novos, manter os 6 atuais (incluindo o da Josiane) comentados como versão anterior.
- `supabase/functions/change-plan/index.ts:10` — `PRICE_TO_PLAN`: adicionar os 6 IDs novos → nome do plano, manter os antigos.
- `supabase/functions/stripe-webhook/index.ts:17` — mesmo mapa `PRICE_TO_PLAN`, espelhado manualmente (sem fonte compartilhada — as duas cópias precisam ser editadas juntas).

### 3. `src/features/billing/Billing.tsx` — 5 cópias independentes no mesmo arquivo

1. `plans[]` (Básico ~104-138, Starter ~139-178, Pro ~179-215): `price`, `monthly`, `annualMonthly`, `annualTotal`, `priceId`, `annualPriceId`.
2. `leadTopups` (~79-84) e `aiTopups` (~86-92): `price`, `priceCents`, `priceId` novo do Stripe (top-ups também precisam de Price IDs novos — 6 adicionais, mesma lógica de manter os antigos na allowlist de `create-checkout-session`).
3. `monthlyPriceMap`/`annualPriceMap` (~804-805) — usado para calcular reembolso proporcional no cancelamento. **Risco financeiro real se esquecido** (reembolso calculado com preço errado).
4. `planPrices` (~944-947) — banner "Plano atual" (linha ~1080).
5. Nenhuma mudança de texto necessária no selo "-10%" (linha ~1246) — desconto continua ~10%.

### 4. `src/features/landing/Landing.tsx` — array de planos próprio, duplicado

`plans[]` (Básico ~254-286, Starter ~287-322, Pro ~323-358): `price`, `monthly`, `annualMonthly`, `annualTotal` — **não compartilha nada com Billing.tsx** (só a tabela de features, via `PLAN_FEATURE_MATRIX`, é compartilhada). Sem Price ID aqui (a Landing linka para `/billing` ou `/auth`, não faz checkout direto). Nenhuma mudança de texto necessária no selo "-10%" (linha ~1151).

### 5. `supabase/functions/_shared/transactional-templates.ts` — e-mails

`PLAN_PRICES` (linha ~24): atualizar os 3 valores (Básico/Starter/Pro). `PLAN_LEADS`/`PLAN_FLOW_LIMITS`/`PLAN_WHATSAPP_LIMITS`/`PLAN_WHATSAPP_CAMPAIGNS`/`PLAN_STORAGE_CAP` **não mudam** (cotas intactas).

**Achado à parte, fora do escopo desta tarefa (mencionar mas não corrigir agora):** `planChangeTemplate` nunca usa o valor real cobrado no Stripe — sempre usa `PLAN_PRICES` hardcoded, diferente de `purchaseTemplate`/`renewalTemplate` que preferem o valor real quando disponível. Isso significa que esse template especificamente depende 100% de `PLAN_PRICES` estar sempre atualizado à mão. Recomendação para o futuro (não faz parte deste plano): fazer `planChangeTemplate` receber o valor real do Stripe do mesmo jeito que os outros dois já fazem.

### 6. Confirmado como limpo — nenhuma mudança necessária

Notificações in-app (nenhuma cita R$, confirmado por busca exaustiva), `PlanChangeNotification.tsx` (só mostra diffs de feature/cota, nunca preço), `Sidebar.tsx`/`Connections.tsx`/`FlowAutomationsList.tsx` (só texto "Fazer upgrade", sem R$), `Ajuda.tsx` (texto descritivo sem valor), `SuspendedScreen.tsx` (não menciona plano/preço), `Dashboard.tsx`/`AdminOrgDetail.tsx` (só nome do plano), `AdminDashboard.tsx` MRR (puxa ao vivo do Stripe, atualiza sozinho), banco de dados (zero referência a preço em qualquer tabela/função/trigger).

## Verificação pós-mudança (antes de considerar concluído)

1. **Cliente real protegido:** confirmar ao vivo, via API do Stripe, que a assinatura da org Josiane (`sub_1UC0NqDEIM6JilOtdabVsiiZ`) continua em `price_1Tl9ZrDEIM6JilOtK8jbYxBG` (R$147) — antes E depois do deploy.
2. **Checkout novo:** criar uma assinatura de teste (org de teste `dizpara-admin`) em cada um dos 3 planos e confirmar que o valor cobrado no Stripe Checkout bate com o novo preço.
3. **Landing pública:** confirmar visualmente que os 3 cards mostram os valores novos.
4. **Reembolso de cancelamento:** simular (sem executar de verdade) o cálculo de `estimatedRefund` pra um plano de teste e confirmar que usa o valor novo.
5. **E-mail de compra:** dispara um e-mail de teste (`purchaseTemplate`) e confirma que mostra o preço novo.
6. **`change-plan` aceita os IDs novos:** tentar trocar de plano na org de teste e confirmar que não cai no erro 400 "priceId inválido".
7. Build limpo (`pnpm build`) + `deno check`/`deno test` nas Edge Functions tocadas, comparado contra baseline via `git stash`.

## Autorização de execução

Cada etapa que toca produção real (criar Price no Stripe, aplicar/deployar código, testar de verdade) segue a disciplina já usada nesta sessão: dry-run antes, confirmação explícita do usuário antes de aplicar de verdade.

## Resultado da execução (2026-09-06, concluída e verificada ao vivo)

Todas as 9 tarefas do plano (`docs/superpowers/plans/2026-09-06-repaginacao-precos.md`) foram concluídas com sucesso. Resumo:

- **12 Price objects novos criados no Stripe** (mensal+anual × Básico/Starter/Pro, mais os 6 top-ups de lead/IA), todos confirmados `active=true` com o `unit_amount` exato.
- **Backend deployado**: `_shared/stripe-prices.ts`, `_shared/transactional-templates.ts`, `change-plan/index.ts`, `stripe-webhook/index.ts`, `create-checkout-session/index.ts` — todos com os Price IDs antigos de ASSINATURA preservados pra sempre (grandfathering), e os Price IDs antigos de TOP-UP retirados só do checkout (mantidos na resolução do webhook).
- **Frontend deployado**: `Billing.tsx` (5 cópias de preço) e `Landing.tsx` (array próprio) — confirmado por conteúdo real de chunk (`Billing-_irun78r.js`, `Landing-CxEvEWF7.js`) que os valores novos (R$87/R$187/R$547) estão presentes e os antigos (R$67/R$147/R$347) foram completamente removidos das telas.
- **Cliente real protegido — confirmado 3 vezes ao vivo** (antes do deploy do backend, depois do deploy do backend, depois do deploy do frontend): a assinatura da org Josiane continua exatamente em `price_1Tl9ZrDEIM6JilOtK8jbYxBG` (R$147/mês), sem nenhuma alteração em nenhum momento.
- **Testes funcionais reais**: `create-checkout-session` cria sessão real (não paga) com `amount_total=18700` (R$187) usando o Price ID novo do Starter; `change-plan` reconhece o Price ID novo do Pro (passa da checagem de allowlist, só falha depois por a org de teste não ter assinatura Stripe real — comportamento esperado).
- `pnpm build` limpo em todos os pontos de checagem; `deno check` sem nenhum erro novo em nenhum arquivo tocado; `deno test` 419/419.

Achado registrado no CLAUDE.md como consequência desta execução: a ausência de uma fonte única de preço no código (5+ cópias independentes em `Billing.tsx`/`Landing.tsx`/`transactional-templates.ts`) é um padrão de risco real pra qualquer reprecificação futura — documentado como armadilha pra não ser redescoberto do zero na próxima vez.
