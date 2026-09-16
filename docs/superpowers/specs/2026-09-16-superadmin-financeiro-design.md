# Superadmin — Bloco A: Inteligência de Receita


> **Status:** design aprovado em 2026-09-16 (via modo de planejamento nativo, brainstorming conduzido com 3 agentes de exploração). Este documento formaliza o design para o histórico do projeto; a implementação segue em plano de tarefas próprio.

## Context

O DizPara está em produção com poucos clientes pagantes (1 a 5 hoje, dezenas esperadas em um ano). O painel de superadmin já é grande — 9 telas, 42 ações administrativas, auditoria imutável, painel de saúde com crons, WhatsApp, erros ao vivo, fila de campanhas, custo de Places API e de IA, e-mail e backup.

O que ele **não** responde é a pergunta mais básica de um negócio: *estou ganhando ou perdendo dinheiro, e com quem?*

Levantamento feito nesta sessão (3 agentes de exploração, leitura do código e das 495 migrations):

- **Nada de receita é persistido.** `subscriptions` tem `UNIQUE(org_id)` — uma linha por org, sobrescrita a cada evento. `admin-stripe-mrr` consulta a Stripe ao vivo e descarta o resultado. Não existe tabela de pagamentos, faturas ou cobranças.
- **Renovação mensal, troca de plano e cancelamento não deixam rastro nenhum no nosso banco.** O webhook sobrescreve o estado e segue. O plano antigo só existe no `previous_attributes` do evento da Stripe, que é descartado.
- **O histórico não está perdido**, porque a Stripe guarda faturas e assinaturas canceladas indefinidamente. Dá para reconstruir o passado a partir de lá.
- **Custo por cliente existe e é completo** para Places API (`places_api_usage_log.cost_usd`, desde 2026-08) e IA (`ai_usage_log.cost_usd`, desde 2026-09), ambos em **USD**, sem nenhum cron que os apague. WhatsApp e e-mail **não têm custo em dinheiro registrado em lugar nenhum** — só volume, e purgado.
- **Não existe nenhum snapshot diário no projeto** para usar como referência. O padrão da casa é log granular por chamada (migrations 433 e 464) + RPC `SECURITY DEFINER` de leitura agregada.

Três defeitos reais encontrados no caminho, que entram neste bloco:

1. `admin-stripe-mrr/index.ts:101-107` mede "cancelados nos últimos 30 dias" filtrando por `created` (data de criação da assinatura), não pela data do cancelamento — responde a pergunta errada.
2. O mesmo arquivo pagina as assinaturas ativas (`:62-94`) mas **não** pagina `trialing_count` (`:97-98`) nem os cancelados (`:101-107`): ambos travam em 100.
3. O cron `cleanup-org-activity-log` (`343:58-84`) preserva eventos de compra por 365 dias, mas a lista dele nunca recebeu `extra_whatsapp_campaigns_purchased`, criado depois (migration 486). **Registro de receita de top-up de WhatsApp está sendo apagado aos 60 dias** — perda de dado financeiro em andamento.

**Resultado pretendido:** uma tela `/admin/financeiro` que responde, com dado do próprio banco, quanto entra por mês e como isso evoluiu, quem entrou e quem saiu, e qual a margem de cada cliente depois de descontar o que ele consumiu e a taxa da Stripe.

**Decisões já tomadas pelo usuário nesta sessão:**

- Escopo: só dinheiro de quem já paga. Funil de aquisição fica para o bloco B (engajamento/churn).
- Margem por cliente = receita − custo variável (Places + IA) − taxa da Stripe. **Custo fixo de infra não é rateado** por cliente; aparece separado, no nível da plataforma, com o cálculo de quantos clientes pagam a infra.
- Câmbio USD→BRL **buscado automaticamente**, por data, "com vários detalhes, tudo bem organizado e funcional".
- Tela nova em `/admin/financeiro`. A Visão Geral continua sendo o resumo e ganha um atalho.
- Sem alertas ativos: o painel só mostra quando ele abre.
- Escala alvo: dezenas de clientes em um ano. Nada de coorte ou LTV — com 3 clientes isso é estatística de mentira.

**Blocos seguintes, já mapeados e fora deste plano:** (B) saúde do cliente e risco de churn · (C) operações sobre conta, incluindo mover membro entre orgs · (D) endurecimento do acesso de superadmin · (E) acabamento do que existe · (F) quebrar `admin-actions/index.ts` (2.091 linhas) e `AdminOrgDetail.tsx` (1.888 linhas), ambos muito acima do limite de 800 do projeto.

---

## Arquitetura

Três fontes, uma tela:

1. **Retrato diário das assinaturas** — um cron pergunta à Stripe, todo dia, o estado de cada assinatura, e grava uma linha por org por dia. MRR ao longo do tempo, entradas, saídas e trocas de plano passam a ser **derivados** da diferença entre dois dias consecutivos, sem depender de capturar eventos em tempo real.
2. **Faturas pagas** — ingeridas da Stripe (histórico completo no primeiro carregamento, e incrementalmente depois), com a **taxa real** cobrada pela Stripe lida do `balance_transaction` de cada cobrança, não estimada por percentual.
3. **Custo variável por cliente** — já existe em `places_api_usage_log` e `ai_usage_log`, convertido para real pela cotação **da data em que o gasto ocorreu**.

Tudo lido por RPCs `SECURITY DEFINER` com guarda `is_platform_admin()`, seguindo o padrão das migrations 433/464/490.

---

## Estrutura de arquivos

**Migrations novas** (numerar a partir do próximo livre — conferir `ls supabase/migrations | tail -1`):

- `NNN_billing_history.sql` — tabelas `billing_daily_snapshot`, `billing_invoices`, `fx_rates_daily`; RLS; grants; índices.
- `NNN+1_billing_rpcs.sql` — RPCs de leitura do painel.
- `NNN+2_billing_crons.sql` — agendamento dos dois crons diários.
- `NNN+3_fix_activity_log_retention.sql` — corrige o defeito 3 (retenção do top-up de WhatsApp).

**Edge Functions novas** (`supabase/functions/`):

- `billing-snapshot/` — roda diariamente: busca a cotação do dia, varre as assinaturas na Stripe, grava o snapshot e ingere faturas novas. Uma função só, três passos, porque os três dependem da mesma conexão com a Stripe e devem falhar juntos ou não falhar.
- `billing-backfill/` — carga histórica, rodada sob demanda pelo superadmin (uma vez). Separada porque pagina meses de faturas e não pode compartilhar o caminho do cron diário.

**Edge Function existente a corrigir:**

- `supabase/functions/admin-stripe-mrr/index.ts` — defeitos 1 e 2.

**Frontend novo** (`src/features/admin/`):

- `AdminFinanceiro.tsx` — a tela, montando os blocos abaixo. **Teto de 400 linhas**; o que passar disso vira componente.
- `components/financeiro/MrrEvolutionChart.tsx` — gráfico de evolução (recharts, via os wrappers lazy que já existem em `src/shared/components/charts/LazyCharts.tsx`).
- `components/financeiro/MovementList.tsx` — entradas, saídas e trocas de plano do período.
- `components/financeiro/MarginTable.tsx` — margem por cliente, ordenável.
- `components/financeiro/PlatformResultCard.tsx` — custo fixo, ponto de equilíbrio, resultado consolidado.

**Frontend a alterar:**

- `src/app/App.tsx` — rota `/admin/financeiro` dentro de `<RequireAdmin>`, no mesmo padrão `lazy` + `Suspense` das outras 9.
- `src/shared/components/layout/Sidebar.tsx` — item no grupo **Admin** (o grupo que hoje só tem "Visão Geral").
- `src/shared/components/layout/MobileDrawer.tsx` — mesmo item. **Atenção:** o drawer mobile está desatualizado e hoje já não tem Blog nem Radar; incluir os três de uma vez.
- `src/features/admin/AdminDashboard.tsx` — o cartão de MRR ganha um link "ver detalhe".

---

## Modelo de dados

### `billing_daily_snapshot`

Uma linha por org por dia. É a base de MRR histórico, churn e troca de plano.

```
snapshot_date            date      NOT NULL
org_id                   uuid      NOT NULL REFERENCES organizations(id) ON DELETE CASCADE
stripe_subscription_id   text
plan                     text      NOT NULL
status                   text      NOT NULL
mrr_cents                integer   NOT NULL DEFAULT 0   -- já normalizado para mensal
currency                 text      NOT NULL DEFAULT 'brl'
is_paying                boolean   NOT NULL             -- status em ('active','past_due') e mrr > 0
created_at               timestamptz NOT NULL DEFAULT now()
PRIMARY KEY (snapshot_date, org_id)
```

`ON DELETE CASCADE` e não `SET NULL`: quando a org é excluída o histórico dela vai junto. É o oposto do que `places_api_usage_log` faz, e é deliberado — snapshot de assinatura sem org é linha sem significado, e `delete_org` já grava o desfecho na auditoria.

Normalização para mensal: copiar a lógica que já existe em `admin-stripe-mrr/index.ts:79-82` (ano ÷ 12, semana × 52 ÷ 12, dia × 365 ÷ 12, mês ÷ `interval_count`), **extraindo-a para `supabase/functions/_shared/mrr.ts`** para que as duas funções usem a mesma conta. Hoje ela existe só dentro do `admin-stripe-mrr`.

O plano vem do `PRICE_TO_PLAN` de `stripe-webhook/index.ts:17-59`, **não** da classificação por substring de `price.nickname` usada hoje em `admin-stripe-mrr/index.ts:21-28`, que é frágil e cai em `'outro'` sempre que o apelido do preço na Stripe não contiver a palavra certa. Mover esse mapa para `_shared/` é pré-requisito — hoje ele está duplicado entre `stripe-webhook` e `change-plan`.

### `billing_invoices`

Dinheiro que efetivamente entrou, com a taxa real da Stripe.

```
stripe_invoice_id     text        PRIMARY KEY
org_id                uuid        REFERENCES organizations(id) ON DELETE SET NULL
stripe_customer_id    text
amount_paid_cents     integer     NOT NULL
fee_cents             integer                    -- do balance_transaction; NULL quando indisponível
currency              text        NOT NULL
billing_reason        text                       -- subscription_create | subscription_cycle | subscription_update | manual
plan                  text
period_start          timestamptz
period_end            timestamptz
paid_at               timestamptz NOT NULL
ingested_at           timestamptz NOT NULL DEFAULT now()
```

Aqui `ON DELETE SET NULL`, ao contrário do snapshot: fatura paga é fato contábil e não deve sumir porque a org foi excluída. A RPC de leitura por cliente agrupa as órfãs como "org excluída" em vez de escondê-las — é o defeito que as RPCs existentes têm (`admin_ai_usage` e `admin_places_api_usage` usam `JOIN` interno, então linhas com `org_id` nulo somem do recorte por org mas continuam nos totais, e os números não fecham).

Chave primária no id da Stripe: a ingestão é idempotente por construção, e reprocessar um período é seguro.

### `fx_rates_daily`

```
rate_date    date    PRIMARY KEY
usd_brl      numeric(12,6) NOT NULL
source       text    NOT NULL          -- 'ptax' | 'fallback_anterior'
fetched_at   timestamptz NOT NULL DEFAULT now()
```

Fonte: PTAX do Banco Central (`olinda.bcb.gov.br`, aberta, sem chave, oficial para efeito contábil no Brasil). **O PTAX não publica cotação em fim de semana nem feriado** — nesse caso o cron repete a última cotação disponível e marca `source = 'fallback_anterior'`, para a tela poder dizer que aquele dia usou a cotação do dia útil anterior em vez de fingir precisão que não tem.

Se a consulta falhar, o cron **não** grava linha. A conversão então usa a última cotação conhecida, e a tela mostra desde quando. Nunca assumir 1:1 nem interromper o painel por falta de câmbio.

### Custo fixo da plataforma

Guardado em `_system_config` (tabela global que já existe), chave `platform_fixed_cost_brl_cents`, editável na própria tela. Valor inicial: **16.666** centavos (VPS Hostinger KVM4 R$159,99 + domínio R$6,67/mês), conforme `Acessos/Custos - DizPARA`. Sem tabela nova para um único número.

---

## RPCs de leitura

Todas seguindo o padrão vigente (`490_fix_fase10_admin_metrics_limit.sql` é o modelo mais recente): `SECURITY DEFINER`, `SET search_path = public`, guarda `IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Acesso negado' USING ERRCODE = 'insufficient_privilege'; END IF;`, e grants `REVOKE ALL ... FROM PUBLIC, anon` + `GRANT EXECUTE ... TO authenticated`.

- `admin_revenue_overview(p_months int default 12)` — série mensal: MRR do último dia de cada mês, clientes pagantes, ticket médio, entradas, saídas e churn percentual. Tudo derivado de `billing_daily_snapshot`.
- `admin_revenue_movements(p_from date, p_to date)` — quem entrou, quem saiu e quem trocou de plano no período, com data e valores antes/depois. Derivado da diferença entre dias consecutivos do snapshot.
- `admin_org_margin(p_from date, p_to date)` — por cliente: receita (de `billing_invoices`), taxa da Stripe, custo de Places e de IA convertidos pela cotação da data de cada gasto, margem em reais e em percentual. **Sem `LIMIT` fixo** — paginação por parâmetro, não o `LIMIT 50` silencioso das RPCs existentes.
- `admin_platform_result(p_from date, p_to date)` — consolidado: receita total, custo variável total, taxas, custo fixo, resultado, e quantos clientes no ticket médio atual pagam o custo fixo.

**Verificação obrigatória de grants** (armadilha registrada no `CLAUDE.md`): confirmar ao vivo com `has_function_privilege` para as **três** roles (`public`, `anon`, `authenticated`) depois de aplicar, nunca confiar no texto da migration.

---

## Crons

Dois jobs diários, agendados pelo padrão do projeto (`cron.schedule` chamando a Edge Function via `pg_net` com token do Vault).

- `billing-daily-snapshot` — 05:10 UTC (depois do fechamento do dia em São Paulo e antes do cron de limpeza das 06:30).
- O câmbio é buscado **dentro** da mesma função, antes do snapshot, porque a conversão de custo depende dele.

**Ao agendar, usar `cron.unschedule(jobid bigint)`, nunca a versão que recebe texto** — o `CLAUDE.md` registra que `cron.unschedule('nome')` é no-op silencioso neste projeto, porque filtra por `username` e todos os jobs foram criados como `postgres` enquanto as migrations são aplicadas como `supabase_admin`. Buscar o `jobid` por nome primeiro. E dry-run confirmando que sobrou exatamente 1 linha.

**Autenticação da Edge Function:** as duas funções novas não podem ser chamáveis por usuário comum. `billing-snapshot` valida um segredo compartilhado (mesmo padrão dos outros crons); `billing-backfill` usa `requireAdmin` de `_shared/admin-auth.ts`, porque quem dispara é o superadmin pela tela.

---

## A tela `/admin/financeiro`

Cinco blocos, de cima para baixo:

1. **Resumo** — MRR atual, variação contra o mês anterior, clientes pagantes, ticket médio, churn do mês. Reaproveitar o formato de `KpiCard` de `AdminDashboard.tsx:397` — e, já que ele hoje está duplicado com o `StatTile` de `BusinessOverviewLive.tsx:107`, extrair para `src/features/admin/components/KpiCard.tsx` e fazer os dois usarem o mesmo.
2. **Evolução** — gráfico de linha do MRR por mês, com seletor de janela (6/12/24 meses). Primeiro uso de recharts no admin; hoje os dois "gráficos" existentes são barras de CSS feitas à mão (`AiUsagePanel.tsx:82`, `PlacesApiUsagePanel.tsx:99`).
3. **Movimentações do período** — entradas, saídas e trocas de plano, cada linha com data, cliente, e o valor que entrou ou saiu do MRR.
4. **Margem por cliente** — tabela ordenável: receita, custo Places, custo IA, taxa Stripe, margem R$ e %. Margem negativa destacada. Linha de org excluída aparece como "org excluída", não sumida.
5. **Resultado da plataforma** — receita total, custo variável, taxas, custo fixo (editável ali), resultado do mês, e o ponto de equilíbrio em número de clientes.

Estado vazio honesto: enquanto o backfill não rodou, cada bloco diz o que falta e oferece o botão de carga histórica — nunca mostra zero como se fosse resultado.

---

## Correções de defeito incluídas

- `admin-stripe-mrr/index.ts`: paginar `trialing`; **remover** o contador de cancelados quebrado em vez de consertá-lo, porque churn passa a vir do snapshot, que é a fonte correta; trocar a classificação por substring pelo `PRICE_TO_PLAN` compartilhado.
- Cron de retenção: acrescentar `extra_whatsapp_campaigns_purchased` à lista de 365 dias em `343:67-71`. **Isso não recupera o que já foi apagado** — o backfill da Stripe cobre esse buraco, já que top-up é cobrança e portanto tem fatura.

---

## Verificação

1. `pnpm build` limpo (`tsc -b` + vite). Lembrar que `npx tsc --noEmit -p .` é no-op neste repo.
2. Toda migration: dry-run em `BEGIN;`/`ROLLBACK;` via SSH antes de aplicar de verdade.
3. Depois de aplicar: `has_function_privilege` ao vivo para `public`, `anon` e `authenticated` em cada RPC nova; esperado `false` para as duas primeiras e `true` para a terceira (a guarda interna é quem barra).
4. Teste negativo real: chamar cada RPC nova e as duas Edge Functions novas **com o token de um usuário comum** (org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77`, nunca org de cliente real) e confirmar erro de permissão, não dado.
5. `deno check` nas funções tocadas, comparado contra a baseline via `git stash` — este projeto tem dezenas de erros pré-existentes; o critério é **nenhum erro novo**, não zero erro.
6. Suíte Deno completa passando.
7. Conferência dos números contra a realidade: o MRR calculado pelo snapshot tem que bater com o painel da própria Stripe no mesmo dia, e a soma das faturas ingeridas tem que bater com o extrato do mês. Divergência de centavo por arredondamento é aceitável; divergência estrutural não.
8. Cron: confirmar com `SELECT jobname, schedule FROM cron.job` que existe exatamente **uma** linha por job novo, e conferir a primeira execução real no dia seguinte.
9. Deploy do frontend verificado por **conteúdo** — achar o chunk real de `AdminFinanceiro` e confirmar uma string literal nova. Hash do `index-*.js` não prova publicação de chunk lazy.

---

## O que este plano deliberadamente não faz

- Coorte, LTV e previsão de receita — com menos de 5 clientes seriam números sem significado.
- Alerta ativo por WhatsApp ou e-mail — decisão explícita do usuário: só o painel.
- Rateio do custo fixo por cliente — deixa o número por cliente variar quando outro cliente entra ou sai, sem nada ter mudado nele.
- Custo de WhatsApp e de e-mail por cliente — não existe registro em dinheiro para isso hoje; criá-lo é um bloco próprio.
- Quebrar `admin-actions/index.ts` e `AdminOrgDetail.tsx` — nenhum dos dois é tocado aqui; fica para o bloco F.
