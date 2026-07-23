# Anti-abuso no Cancelamento de Assinatura — Design

## Contexto

Hoje `cancel-subscription/index.ts` sempre calcula um reembolso proporcional **por tempo restante do ciclo** (`amountPaid × remainingMs/totalMs`) e emite via `stripe.refunds.create`, sem qualquer histórico de quantas vezes a org já cancelou, nem verificação de uso da cota antes de reembolsar. Isso abre dois golpes distintos:

1. **Assinar → cancelar → assinar → cancelar, todo mês, sempre com reembolso proporcional** — a org nunca paga de fato, só perde uma fração pequena por não usar 100% do ciclo.
2. **Assinar → drenar toda a cota do plano (leads, campanhas) em 1-2 dias → cancelar** — mesmo na primeira vez, sem repetição, o reembolso por tempo devolve ~90%+ do valor mesmo tendo consumido 100% do valor do plano.

Este design resolve os dois, mantendo o cancelamento em si sempre disponível (nunca bloqueamos o usuário de cancelar — só ajustamos quando e quanto é reembolsado).

## Regras (nesta ordem de avaliação)

Ao receber um pedido de cancelamento, `cancel-subscription` avalia, nesta ordem:

### 1. Reincidência (vitalícia, por org OU por cartão)

Consulta a tabela `subscription_refunds` (nova, ver Modelo de Dados) por `org_id` e por `card_fingerprint` do método de pagamento atual. Se o total de reembolsos já emitidos pra QUALQUER um dos dois for `>= 1 + organizations.refund_exceptions_granted`, a org é **reincidente**.

- **Não-reincidente:** segue para a regra 2 (janela mínima) e 3 (fórmula uso+tempo) normalmente — pode receber reembolso.
- **Reincidente:** cancelamento é **agendado pro fim do ciclo já pago** (`stripe.subscriptions.update(subId, {cancel_at_period_end: true})`), **sem tentar reembolso**. A org mantém acesso normal até o período pago terminar; no vencimento natural, o Stripe emite `customer.subscription.deleted` e o webhook já existente (`stripe-webhook/index.ts:645`) rebaixa pra Básico e envia o e-mail de cancelamento — nenhuma lógica nova de webhook é necessária aqui.
- Vitalício: não reseta com o tempo, nem ao trocar de plano, nem ao reassinar depois de cancelar.
- Rastreio por cartão fecha a evasão óbvia de "criar uma org nova pra resetar o contador" — se o mesmo cartão (fingerprint da Stripe, não guardamos dado sensível de cartão) já recebeu um reembolso em QUALQUER org, essa org também é tratada como reincidente.
- **Limitação aceita:** não cobre alguém que também troca de e-mail/CPF/cartão a cada tentativa — isso é evasão de identidade, fora do alcance de uma regra automática; o histórico fica visível no painel admin pra revisão manual se o padrão for suspeito (ex.: mesmo IP, nome parecido).

### 2. Janela mínima de 2 dias

Se a assinatura está a menos de 2 dias do início do ciclo atual (assinatura nova ou renovação), **cancela normalmente mas sem reembolso**, independente de uso. Camada de segurança bruta que não depende de nenhuma leitura de cota — cobre o golpe mais óbvio mesmo se a fórmula da regra 3 tiver algum edge case.

### 3. Fórmula de reembolso: tempo E uso, o que for mais restritivo

Pra quem passou as regras 1 e 2, o valor do reembolso deixa de ser só por tempo:

```
fração_tempo   = tempo_restante_do_ciclo / tempo_total_do_ciclo         (como já é hoje)
fração_cota    = 1 − max(leads_used/leads_limit, whatsapp_campaigns_used/whatsapp_campaign_limit)
                   — ignora dimensão com limite 0 (ex.: Básico sem WhatsApp);
                     se as duas forem 0 (não deveria acontecer, leads_limit
                     nunca é 0), usa só fração_tempo como fallback
fração_final   = MIN(fração_tempo, fração_cota)
reembolso      = valor_pago_na_última_fatura × fração_final
```

`leads_used`/`whatsapp_campaigns_used` já são contadores **do ciclo atual** (resetam a cada renovação/reset de ciclo — comportamento já existente, migrations 034 e 279), então não precisam de ajuste extra: o valor lido na hora do cancelamento já reflete uso "desde que o ciclo começou".

Campanhas de e-mail ficam fora da fração de uso (e-mail é ilimitado, não há denominador pra calcular uma proporção).

## Fluxo atualizado do `cancel-subscription`

1. Busca `stripeSub` com `payment_intent.payment_method` expandido (mesma chamada já feita hoje pra buscar a última fatura — só adiciona um campo ao `expand`, sem chamada extra).
2. Extrai `card_fingerprint` (`payment_method.card.fingerprint`, `null` se o método não for cartão).
3. Conta reincidência (regra 1). Se reincidente → agenda `cancel_at_period_end`, grava log de auditoria, retorna resposta com `refund_amount_cents: 0` e `reason: 'reincident'`.
4. Se não-reincidente, checa janela de 2 dias (regra 2). Se dentro da janela → cancela na hora, sem reembolso, `reason: 'minimum_window'`.
5. Caso contrário, calcula `fração_final` (regra 3), cancela na hora, tenta o reembolso na Stripe pelo valor calculado (mesma chamada `stripe.refunds.create` já existente, só que alimentada pela fórmula nova).
6. Se o reembolso for de fato emitido (`refundId` presente e `amount > 0`), grava uma linha em `subscription_refunds` (org_id, card_fingerprint, valor, stripe_refund_id) — isso é o que alimenta a regra 1 nas próximas vezes.
7. Loga o evento via `log_org_event` (`subscription_cancel_requested`, com o resultado: reembolso emitido / bloqueado por qual regra / recusado pela Stripe).

Locking de concorrência (o mecanismo `canceling`/`canceling_since` que já existe) é preservado sem mudanças — a contagem de reincidência entra ANTES de adquirir esse lock, como uma leitura read-only.

## Reativação de cancelamento agendado

Novo: enquanto a subscription está com `cancel_at_period_end = true` mas ainda dentro do período pago (reincidente que ainda não chegou o vencimento), a org pode desfazer — `stripe.subscriptions.update(subId, {cancel_at_period_end: false})` — via um botão "Reativar assinatura" em `Billing.tsx`. Reduz fricção e chamados de suporte pra quem cancelou por engano ou mudou de ideia. Não é um reembolso nem um novo "passe" — é literalmente desfazer o agendamento, a assinatura nunca chegou a ser cancelada de fato.

## Modelo de dados (nova migration)

```sql
CREATE TABLE public.subscription_refunds (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  stripe_customer_id text NOT NULL,
  card_fingerprint   text,              -- null se o método de pagamento não for cartão
  refund_amount_cents int NOT NULL CHECK (refund_amount_cents > 0),
  stripe_refund_id   text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON public.subscription_refunds (org_id);
CREATE INDEX ON public.subscription_refunds (card_fingerprint) WHERE card_fingerprint IS NOT NULL;

ALTER TABLE public.organizations
  ADD COLUMN refund_exceptions_granted int NOT NULL DEFAULT 0;
```

Só `service_role` escreve em `subscription_refunds` (é a Edge Function, com a Service Role Key, quem grava). Leitura exposta ao painel admin via Edge Function própria (mesmo padrão de `admin-actions`/`get_org_stats`), nunca direto pelo cliente.

## Painel do admin (`AdminOrgDetail.tsx`)

- Nova seção "Histórico de reembolsos": lista as linhas de `subscription_refunds` da org (data, valor, se o cartão já apareceu em outra org — sinalizado visualmente).
- Botão "Conceder reembolso extra" (mesmo padrão visual de "Ajustar limite de leads"): incrementa `refund_exceptions_granted` via nova action `grant_refund_exception` no `admin-actions`, audit-logado como as demais.
- **Aviso visual na própria tela da org:** quando essa org tiver um cancelamento com reembolso solicitado/emitido/bloqueado registrado (via `subscription_refunds` ou via o evento `subscription_cancel_requested` do log de auditoria), a tela mostra um banner (mesmo estilo do banner roxo "Modo Admin" já existente no topo da página) resumindo o último evento: valor solicitado, se foi aprovado ou recusado pela Stripe, ou qual regra bloqueou. Não há e-mail nem alerta ativo — o aviso só aparece quando o admin abre a tela daquela org, exatamente como as outras informações da página.

## Frontend (`Billing.tsx`)

- `cancel-subscription` já retorna `refund_amount_cents`/`refund_id`; passa a retornar também `reason` quando o reembolso for zero por regra (`'reincident'` | `'minimum_window'` | `null` quando reembolso normal foi tentado). O frontend mostra a mensagem certa pra cada caso (ex.: "cancelamento agendado pro fim do ciclo em {data}, sem reembolso — você já utilizou seu reembolso proporcional anteriormente" vs. "cancelado, sem reembolso — dentro da janela mínima de 2 dias do ciclo").
- Novo botão "Reativar assinatura" quando `cancel_at_period_end === true` e a subscription ainda não expirou.

## E-mail de cancelamento

`cancellationTemplate` (já existe, já dispara automaticamente tanto no cancelamento imediato quanto no agendado via webhook) passa a incluir o valor do reembolso emitido, ou o motivo de não ter tido reembolso — documentação por escrito pros dois lados em caso de disputa/chargeback. Esse é o único e-mail tocado por este design; não há alerta ativo por e-mail pro superadmin (decisão explícita — só log de auditoria + banner na tela da org, ver seção do painel admin acima).

## Ação operacional (fora do código)

O `create-portal-session/index.ts` abre o Portal de Cobrança nativo da Stripe. Se a configuração desse portal (painel Stripe → Configurações → Portal do cliente) permitir "Cancelar assinatura" por lá, todas as regras acima são contornáveis — o cancelamento aconteceria direto na Stripe sem passar pelo nosso endpoint. **Ação necessária, fora deste código:** desabilitar a opção de cancelamento nesse portal, mantendo só atualização de cartão/histórico de faturas — força todo cancelamento a passar por `cancel-subscription`.

## Fora de escopo / riscos aceitos

- Evasão via novo e-mail + novo cartão + nova org simultaneamente (identidade completamente nova a cada tentativa) — não é detectável por regra automática; fica pra revisão manual via padrões suspeitos no painel admin.
- Chargebacks (disputa direto com o banco, ignorando o cancelamento pelo app) — tratado pelo fluxo de disputa da própria Stripe, não coberto por este design.
- Cota semanal de IA (`ai_weekly_quota`) não entra na fórmula de uso — é semanal, não alinhada ao ciclo mensal de cobrança; leads e campanhas de WhatsApp já cobrem os dois principais recursos consumíveis do ciclo.

## Adendo — Sinais cruzados adicionais (pós-revisão de segurança)

A revisão de segurança da implementação inicial (rastreio só por `card_fingerprint`) achou dois gaps reais: (1) uma race condition entre orgs diferentes compartilhando o mesmo cartão cancelando quase ao mesmo tempo — corrigida com um `pg_advisory_xact_lock` atômico (`claim_refund_slot`, ver abaixo); (2) pagamento por boleto/Pix não gera fingerprint, então o rastreio cruzado cai pra "só por org" pra esses métodos, permitindo reset via nova org. Esse adendo fecha a race condition e amplia o rastreio com dois sinais adicionais, decididos com o usuário:

### Reserva atômica (`claim_refund_slot`)

Nova função Postgres, chamada logo antes de qualquer tentativa real de reembolso (depois do cancelamento no Stripe já ter sido confirmado): trava um `pg_advisory_xact_lock` no fingerprint do cartão (ou no `org_id`, se não houver cartão), conta reincidência dentro dessa trava, e — se elegível — insere imediatamente uma linha placeholder em `subscription_refunds` (reservando a vaga) antes de chamar a Stripe. Isso serializa qualquer chamada concorrente pro mesmo cartão/org, de qualquer org, fechando a race. A chamada de reembolso na Stripe agora carrega `metadata.source` pra nunca reaproveitar um reembolso não relacionado já existente no mesmo `payment_intent` (ex.: reembolso manual de suporte).

### Sinais adicionais: e-mail (cobrança + login) e IP do cancelamento

`subscription_refunds` ganha 3 colunas novas, preenchidas no momento do cancelamento (nenhuma coleta nova acontece na assinatura):
- `billing_email` — e-mail do Stripe Customer (já existe em todo cliente Stripe, capturado via checkout).
- `account_email` — e-mail de login do dono da org (já existe, via `auth.users`).
- `ip_address` — IP do próprio request de cancelamento (`x-forwarded-for`).

A contagem de reincidência (tanto a leitura cedo que decide o branch quanto a `claim_refund_slot`) passa a considerar `org_id OR card_fingerprint OR billing_email OR account_email OR ip_address` — reincidente se qualquer um desses já aparece em `subscription_refunds` com reembolso emitido antes.

**Decisão deliberada:** o `pg_advisory_xact_lock` da reserva atômica continua travado só no cartão/org — não trava também em e-mail/IP. Isso cobre com atomicidade total o vetor mais grave (2 orgs cancelando literalmente ao mesmo tempo com o mesmo cartão) sem multiplicar locks (risco de deadlock por ordem inconsistente entre 4+ chaves). E-mail/IP entram só na contagem (mesmo padrão da checagem cedo, não-atômica) — isso é suficiente pro padrão mais comum de evasão (criar org nova dias/semanas depois, não simultaneamente), já que nesse caso a linha anterior já está commitada no banco quando a nova tentativa lê a contagem.

**Residual aceito:** telefone e CPF/CNPJ ficam fora — exigiriam habilitar coleta desses campos na tela de checkout da Stripe, mudando a experiência de todo assinante (não só de quem cancela depois). Fica como decisão de produto separada, não implementada agora.
