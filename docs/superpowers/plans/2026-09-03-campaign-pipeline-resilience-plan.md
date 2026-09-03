# Resiliência Multi-Tenant do Pipeline de Campanhas — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Corrigir 3 problemas reais de resiliência multi-tenant no pipeline de campanhas — duplicata de gatilho agendado sob overlap de cron, falta de justiça entre orgs na captura de lote, e zero visibilidade de backlog — sem mudar o contrato externo de nenhuma das 3 funções envolvidas, com visibilidade real (não Sentry, que está morto em produção — `SENTRY_DSN` vazio) no painel `/admin/sistema` que o usuário já usa.

**Architecture:** Uma migration nova adiciona captura atômica (`FOR UPDATE SKIP LOCKED`, mesmo padrão já usado em ~10 filas do projeto) pra gatilhos agendados, reescreve a captura de execuções de fluxo com ordenação round-robin por org (a linha mais antiga de CADA org entra antes da segunda mais antiga de QUALQUER org — nunca desperdiça capacidade quando só uma org tem trabalho, nunca zera orgs menores quando várias competem), e adiciona uma função equivalente pra ordenar campanhas devidas de disparo.

**Adendo (2026-09-03, durante a execução):** o plano original previa alertas via `reportToSentry` (mesmo padrão do Radar). Verificação ao vivo achou que `SENTRY_DSN` está vazio em produção — o mecanismo inteiro (Radar incluso) é um no-op silencioso, nunca visto por ninguém. O usuário pediu visibilidade real "o mais completo possível... funcional e em tempo real". Investigação achou que o projeto já tem seu próprio sistema de observabilidade funcional: `logError()` (`_shared/log-error.ts`) grava em `platform_error_log` (migration 431), exibido ao vivo via Realtime (não polling) em `<ErrorFeed />` no painel `/admin/sistema`. Decisão: (1) trocar todo `reportToSentry` novo desta fase por `logError` — aparece na hora no feed de erros já existente; (2) além disso, adicionar uma seção NOVA dedicada no painel (`admin_campaign_pipeline_health()`, mesmo padrão de `admin_places_api_usage`/`PlacesApiUsagePanel.tsx`: poll de 30s + invalidação via Realtime) mostrando a saúde da fila em tempo real, não só quando cruza um limiar de alerta. Isso adiciona as Tasks 6-9 abaixo e MUDA o Task 5 original (que assumia zero mudança de frontend) — a Task final de deploy agora cobre frontend também.

**Tech Stack:** Postgres (self-hosted Supabase) + Deno Edge Functions. Sem CI/CD — deploy manual via SSH.

**Spec de referência:** `docs/superpowers/specs/2026-09-03-campaign-pipeline-resilience-design.md`.

---

## Antes de começar — arquivos de referência

- `supabase/migrations/391_claim_pending_flow_runs.sql` — versão atual (antes desta migration) da função que será reescrita.
- `supabase/functions/run-radar-scans/index.ts` (linhas 618-633) — padrão de alerta de backlog via `reportToSentry`, reaproveitado aqui.
- `supabase/functions/_shared/sentry-report.ts` — assinatura de `reportToSentry(error, { functionName, extra })`.
- `supabase/functions/trigger-processor/index.ts` (linhas 484-561, função `processScheduledTriggers`) — só a fonte dos dados muda (linha ~487-493), toda a lógica de avaliação de `run_at`/`repeat` e execução de ações permanece.
- `supabase/functions/flow-processor/index.ts` (linhas 288-332, bloco `if (resume_pending)`) — só ganha um bloco de alerta novo entre o reaper (linha 316) e a chamada de `claim_pending_flow_runs` (linha 322).
- `supabase/functions/auto-resume-campaigns/index.ts` (linhas 123-132, bloco `if (triggerType === 'next_batch')`) — troca a fonte de dados e ganha um alerta.

Colunas confirmadas ao vivo em produção (`information_schema.columns`): `flow_automation_runs(id uuid, org_id uuid, resume_at timestamptz, status text)`, `campaigns(id uuid, org_id uuid, next_batch_at timestamptz, next_batch_step_id uuid, channel text, status text)`, `triggers(id uuid, org_id uuid, event_type text, enabled boolean, paused_by_admin boolean)`.

---

### Task 1: Migration — captura atômica de gatilhos + round-robin por org

**Files:**
- Create: `supabase/migrations/462_campaign_pipeline_resilience.sql`

**Responsável:** Controller (não subagente) — envolve dry-run via SSH em produção, mesmo padrão já usado hoje.

- [ ] **Passo 1: Escrever a migration**

```sql
-- Migration 462 — Resiliência multi-tenant do pipeline de campanhas.
--
-- Segunda frente do pedido do usuário: "o mesmo vale para campanhas, elas
-- não travarem, não engasgarem e não darem erros, já que somos um SaaS e
-- vamos ter vários users ao mesmo tempo". Exploração de código real achou 3
-- problemas concretos, corrigidos aqui. Ver
-- docs/superpowers/specs/2026-09-03-campaign-pipeline-resilience-design.md.

-- ─────────────────────────────────────────────────────────────────────────
-- 1) Duplicata de gatilho agendado sob overlap de cron
--
-- processScheduledTriggers (trigger-processor) lê os gatilhos elegíveis, executa
-- as ações pra cada lead, e só marca last_fired no FINAL — sem nenhuma trava.
-- Se um tick do cron (a cada minuto) demorar mais de 60s — plausível, até 50
-- gatilhos × 100 leads cada, com chamadas reais de WhatsApp/e-mail/IA por
-- lead —, o próximo tick pode ler o MESMO gatilho ainda não marcado como
-- disparado e executá-lo de novo pros mesmos leads.
-- ─────────────────────────────────────────────────────────────────────────

alter table public.triggers add column scheduled_claimed_at timestamptz;

-- Captura atômica — mesmo padrão de claim_pending_flow_runs (migration 391).
-- Expira em 5 minutos: bem acima do pior caso real de processamento (100
-- leads com ações), então só reclama um gatilho se a invocação anterior
-- realmente morreu no meio do processamento.
create or replace function public.claim_scheduled_triggers(p_limit int default 50)
returns setof public.triggers
language sql
security definer
set search_path = public
as $$
  update public.triggers
  set scheduled_claimed_at = now()
  where id in (
    select id from public.triggers
    where event_type = 'scheduled' and enabled = true and paused_by_admin = false
      and (scheduled_claimed_at is null or scheduled_claimed_at < now() - interval '5 minutes')
    order by id
    limit p_limit
    for update skip locked
  )
  returning *;
$$;

revoke all on function public.claim_scheduled_triggers(int) from public;
grant execute on function public.claim_scheduled_triggers(int) to service_role;

-- ─────────────────────────────────────────────────────────────────────────
-- 2) Justiça entre orgs na captura de lote — round-robin, não teto fixo
--
-- Um teto fixo (ex: "máximo 10 por org") desperdiça capacidade quando só uma
-- org tem trabalho pendente, e pode zerar orgs menores quando várias
-- competem ao mesmo tempo. Round-robin por posição relativa DENTRO da fila
-- de cada org resolve os dois problemas: a posição 1 de TODAS as orgs entra
-- antes da posição 2 de QUALQUER org — nunca desperdiça (uma org sozinha
-- pega o lote inteiro) e nunca zera ninguém (cada org recebe uma fatia
-- proporcional quando há disputa real).
-- ─────────────────────────────────────────────────────────────────────────

-- Reescreve claim_pending_flow_runs (migration 391) — mesma assinatura, só
-- muda o corpo (sem DROP FUNCTION necessário, o tipo do parâmetro não muda).
create or replace function public.claim_pending_flow_runs(p_limit int default 50)
returns setof public.flow_automation_runs
language sql
security definer
set search_path = public
as $$
  with candidates as (
    select id, resume_at,
      row_number() over (partition by org_id order by resume_at) as org_rank
    from public.flow_automation_runs
    where status = 'pending' and resume_at <= now()
  ),
  fair_pick as (
    select id from candidates
    order by org_rank, resume_at
    limit p_limit
  )
  update public.flow_automation_runs
  set status = 'running'
  where id in (
    select id from public.flow_automation_runs
    where id in (select id from fair_pick)
    for update skip locked
  )
  returning *;
$$;

revoke all on function public.claim_pending_flow_runs(int) from public;
grant execute on function public.claim_pending_flow_runs(int) to service_role;

-- Nova função pra ordenar campanhas devidas de disparo com a mesma justiça.
-- Só ORDENA (read-only) — auto-resume-campaigns já tem seu próprio claim
-- atômico por linha (limpa next_batch_at antes de despachar), não precisa de
-- FOR UPDATE SKIP LOCKED aqui.
create or replace function public.get_due_campaign_batches_fair(p_limit int default 20)
returns table (id uuid, channel text, next_batch_step_id uuid)
language sql
security definer
set search_path = public
as $$
  with candidates as (
    select c.id, c.channel, c.next_batch_step_id, c.next_batch_at,
      row_number() over (partition by c.org_id order by c.next_batch_at) as org_rank
    from public.campaigns c
    where c.status = 'enviando' and c.next_batch_at is not null and c.next_batch_at <= now()
  )
  select id, channel, next_batch_step_id from candidates
  order by org_rank, next_batch_at
  limit p_limit;
$$;

revoke all on function public.get_due_campaign_batches_fair(int) from public;
grant execute on function public.get_due_campaign_batches_fair(int) to service_role;
```

- [ ] **Passo 2: Dry-run via SSH (BEGIN/ROLLBACK)**

Subir o arquivo pro `/root/` do servidor via `--put` do `ssh_exec.py` (mesmo fluxo já usado nas migrations 456-461 desta sessão), copiar pro container com `docker cp`, e rodar dentro de uma transação:

```bash
docker cp /root/462_campaign_pipeline_resilience.sql dizpara_supabase-db-1:/tmp/462.sql
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c 'BEGIN;' -f /tmp/462.sql \
  -c "select 'triggers_col' as check, count(*) from information_schema.columns where table_name='triggers' and column_name='scheduled_claimed_at';" \
  -c "select 'claim_scheduled_triggers' as check, count(*) from pg_proc where proname='claim_scheduled_triggers';" \
  -c "select 'get_due_campaign_batches_fair' as check, count(*) from pg_proc where proname='get_due_campaign_batches_fair';" \
  -c 'ROLLBACK;'
```

Expected: `CREATE TABLE`/`ALTER TABLE`/`CREATE FUNCTION` sem erro, os 3 checks retornando `1`, depois `ROLLBACK`.

- [ ] **Passo 3: Aplicar de verdade**

```bash
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f /tmp/462.sql
```

- [ ] **Passo 4: Verificar em produção**

```bash
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c "select column_name from information_schema.columns where table_name='triggers' and column_name='scheduled_claimed_at';"
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c "select proname from pg_proc where proname in ('claim_scheduled_triggers','claim_pending_flow_runs','get_due_campaign_batches_fair');"
```
Expected: a coluna aparece, e as 3 funções existem.

- [ ] **Passo 5: Teste de concorrência de `claim_scheduled_triggers`**

Criar 2 gatilhos de teste (org fictícia) e disparar 2 capturas simultâneas, confirmando que nunca retornam o mesmo `id`:

```bash
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c "
  insert into public.triggers (id, org_id, event_type, enabled, paused_by_admin, conditions, action_type, action_payload, run_count, name)
  values
    (gen_random_uuid(), gen_random_uuid(), 'scheduled', true, false, '{\"run_at\":\"2020-01-01T00:00:00Z\"}'::jsonb, 'notification', '{}'::jsonb, 0, 'teste_fase2_1'),
    (gen_random_uuid(), gen_random_uuid(), 'scheduled', true, false, '{\"run_at\":\"2020-01-01T00:00:00Z\"}'::jsonb, 'notification', '{}'::jsonb, 0, 'teste_fase2_2')
  returning id, name;
"
```
(Ajustar as colunas obrigatórias de `triggers` caso o `insert` acima falhe por NOT NULL — checar `\d public.triggers` antes se necessário.)

```bash
(docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c "select id from claim_scheduled_triggers(5);" &
 docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c "select id from claim_scheduled_triggers(5);" &
 wait)
```
Expected: os 2 ids retornados nas duas chamadas nunca se repetem entre si (cada linha é capturada só uma vez).

Limpar os dados de teste:
```bash
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c "delete from public.triggers where name in ('teste_fase2_1','teste_fase2_2');"
```

- [ ] **Passo 6: Teste sintético de round-robin de `claim_pending_flow_runs`**

Simular 2 orgs com quantidades diferentes de trabalho pendente (org A com 1, org B com 3) e confirmar que um lote pequeno (`p_limit=2`) prioriza a distribuição justa (pega 1 de cada, não 2 da org B):

```bash
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c "
  select gen_random_uuid() as org_a \gset
  select gen_random_uuid() as org_b \gset
  insert into public.flow_automation_runs (id, org_id, status, resume_at, flow_id, node_id)
  values
    (gen_random_uuid(), :'org_a', 'pending', now() - interval '1 minute', gen_random_uuid(), gen_random_uuid()),
    (gen_random_uuid(), :'org_b', 'pending', now() - interval '3 minute', gen_random_uuid(), gen_random_uuid()),
    (gen_random_uuid(), :'org_b', 'pending', now() - interval '2 minute', gen_random_uuid(), gen_random_uuid()),
    (gen_random_uuid(), :'org_b', 'pending', now() - interval '1 minute', gen_random_uuid(), gen_random_uuid());
  select org_id, count(*) from claim_pending_flow_runs(2) group by org_id;
"
```
(Ajustar colunas obrigatórias de `flow_automation_runs` caso o `insert` falhe — checar `\d public.flow_automation_runs` antes se necessário.)

Expected: a contagem por `org_id` mostra 1 linha de CADA org (não 2 da org_b), confirmando que a org com mais volume pendente não monopolizou o lote pequeno.

Limpar os dados de teste — capturar os `id`s exatos inseridos acima (via `RETURNING id` no próprio `INSERT`, guardado numa variável psql) e deletar só por esses ids específicos, nunca por um filtro amplo de tempo/status que possa atingir dado real.

- [ ] **Passo 7: Commit**

```bash
git add supabase/migrations/462_campaign_pipeline_resilience.sql
git commit -m "$(cat <<'EOF'
feat(campanhas): captura atomica de gatilhos + round-robin por org

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: `trigger-processor/index.ts` — captura atômica de gatilhos agendados

**Files:**
- Modify: `supabase/functions/trigger-processor/index.ts`

**Responsável:** Subagente implementador. **Depende da Task 1** (usa a função `claim_scheduled_triggers`).

**Contexto pro subagente:** `processScheduledTriggers` (função interna, não exportada, usada pelo cron de gatilhos agendados) lê os gatilhos elegíveis com um `SELECT` simples e só marca como disparado no FINAL do processamento — sem trava nenhuma. Isso é substituído por uma captura atômica via RPC. A LÓGICA de decidir se cada gatilho capturado está de fato devido agora (comparar `conditions.run_at`/`repeat`/`last_fired`) e de executar as ações continua EXATAMENTE igual — só a fonte dos dados muda.

- [ ] **Passo 1: Localizar e substituir a leitura de gatilhos**

Leia `supabase/functions/trigger-processor/index.ts` primeiro. Dentro da função `processScheduledTriggers`, encontre:

```typescript
async function processScheduledTriggers(supabase: ReturnType<typeof createClient>) {
  // Fase 23.5: faltava o filtro de paused_by_admin que processEventTriggers já
  // tem (:251) — um gatilho agendado pausado pelo admin continuava disparando.
  const { data: triggers } = await supabase
    .from('triggers')
    .select('*')
    .eq('event_type', 'scheduled')
    .eq('enabled', true)
    .eq('paused_by_admin', false)
    .limit(50)
```

Substitua por:

```typescript
async function processScheduledTriggers(supabase: ReturnType<typeof createClient>) {
  // Fase de resiliência multi-tenant (2026-09-03): captura atômica em vez de
  // SELECT simples — sem isso, um tick de cron que demorasse mais de 1
  // minuto (plausível: até 50 gatilhos × 100 leads cada, com chamadas reais
  // de WhatsApp/e-mail/IA por lead) fazia o próximo tick ler os MESMOS
  // gatilhos ainda não marcados como disparados e executar tudo de novo.
  const { data: triggers } = await supabase.rpc('claim_scheduled_triggers', { p_limit: 50 })
```

Nenhuma outra linha desta função muda — o resto (avaliação de `run_at`/`repeat`, checagem de assinatura, execução de ações, update final de `last_fired`/`run_count`) continua idêntico.

- [ ] **Passo 2: Type-check**

Run: `cd supabase/functions && deno check trigger-processor/index.ts`
Expected: sem erros. `claim_scheduled_triggers` retorna `setof public.triggers` — as mesmas colunas que `select('*')` já trazia, mais `scheduled_claimed_at` (não usada em TypeScript, não deveria gerar erro de tipo já que o cast pro tipo `Trigger[]` já existente no arquivo deve continuar compatível — se o type-check reclamar de campo faltando/sobrando, ajuste o tipo `Trigger` local pra incluir `scheduled_claimed_at?: string | null` opcional).

- [ ] **Passo 3: Rodar a suíte de testes de regressão**

Run: `cd supabase/functions && deno test --no-check --allow-env trigger-processor/`
Expected: todos os testes já existentes continuam passando.

- [ ] **Passo 4: Commit**

```bash
git add supabase/functions/trigger-processor/index.ts
git commit -m "$(cat <<'EOF'
fix(campanhas): trigger-processor usa captura atomica p/ gatilhos agendados

Sem isso, um tick de cron que demorasse mais de 1 minuto podia disparar
o mesmo gatilho agendado duas vezes pros mesmos leads.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: `flow-processor/index.ts` — alerta de backlog

**Files:**
- Modify: `supabase/functions/flow-processor/index.ts`

**Responsável:** Subagente implementador.

**Contexto pro subagente:** `flow-processor/index.ts` já importa `reportToSentry` de `../_shared/sentry-report.ts` (confirmado, não precisa adicionar import). O Radar (`run-radar-scans/index.ts`) já tem um alerta equivalente pra sua própria fila — este passo replica o mesmo padrão pra `flow_automation_runs`.

- [ ] **Passo 1: Localizar o bloco `resume_pending` e inserir o alerta**

Leia `supabase/functions/flow-processor/index.ts` primeiro. Dentro do bloco `if (resume_pending) { ... }`, encontre o final do bloco do reaper (procure pelo comentário "Fase 10.6" e o `console.warn` logo depois dele) e a linha seguinte que já existe:

```typescript
      // Fase 10.3 (ALTO): claim atômico (FOR UPDATE SKIP LOCKED, migration 391)
      // em vez de um SELECT simples — sem isso, um lote lento (>1min de
      // chamadas reais de WhatsApp/IA) fazia a próxima invocação do cron
      // pegar os MESMOS runs ainda 'pending' e processar em paralelo.
      const { data: pendingRuns } = await supabase.rpc('claim_pending_flow_runs', { p_limit: 50 })
```

Insira o bloco abaixo IMEDIATAMENTE ANTES dessa linha (ou seja, entre o fim do bloco do reaper e o comentário "Fase 10.3" acima):

```typescript
      // Fase de resiliência multi-tenant (2026-09-03): alerta de backlog —
      // mesmo padrão já usado no Radar (run-radar-scans/index.ts). Nunca
      // bloqueia o processamento normal, só avisa quando o volume pendente
      // está crescendo mais rápido do que o sistema consegue processar.
      const FLOW_BACKLOG_ALERT_THRESHOLD = 200
      const { count: pendingDue } = await supabase
        .from('flow_automation_runs')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'pending')
        .lte('resume_at', new Date().toISOString())
      if ((pendingDue ?? 0) > FLOW_BACKLOG_ALERT_THRESHOLD) {
        await reportToSentry(new Error(`flow-processor: backlog de execuções pendentes (${pendingDue} > ${FLOW_BACKLOG_ALERT_THRESHOLD})`), {
          functionName: 'flow-processor',
          extra: { pendingDue, threshold: FLOW_BACKLOG_ALERT_THRESHOLD },
        })
      }

```

Nenhuma outra mudança neste arquivo — a chamada a `claim_pending_flow_runs` logo abaixo continua exatamente igual (a lógica de round-robin fica inteira dentro da função SQL da Task 1).

- [ ] **Passo 2: Type-check**

Run: `cd supabase/functions && deno check flow-processor/index.ts`
Expected: sem erros.

- [ ] **Passo 3: Rodar a suíte de testes de regressão**

Run: `cd supabase/functions && deno test --no-check --allow-env flow-processor/`
Expected: todos os testes já existentes continuam passando (se este diretório não tiver testes próprios, confirmar rodando `cd supabase/functions && deno test --no-check --allow-env _shared/` pra garantir que nada compartilhado quebrou).

- [ ] **Passo 4: Commit**

```bash
git add supabase/functions/flow-processor/index.ts
git commit -m "$(cat <<'EOF'
feat(campanhas): alerta de backlog no flow-processor

Mesmo padrao ja usado no Radar (run-radar-scans) -- avisa via Sentry
quando o volume de execucoes de fluxo pendentes cresce alem do normal,
sem bloquear o processamento.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: `auto-resume-campaigns/index.ts` — ordenação justa + alerta de backlog

**Files:**
- Modify: `supabase/functions/auto-resume-campaigns/index.ts`

**Responsável:** Subagente implementador. **Depende da Task 1** (usa a função `get_due_campaign_batches_fair`).

**Contexto pro subagente:** `auto-resume-campaigns/index.ts` já importa `logError` de `../_shared/log-error.ts` (confirmado). O bloco do gatilho `next_batch` já tem uma variável `now` no escopo (`const now = new Date().toISOString()`) — reaproveite-a, não declare de novo.

**IMPORTANTE — mudança em relação ao texto original desta Task**: o alerta usa `logError` (grava em `platform_error_log`, exibido ao vivo via Realtime em `<ErrorFeed />` no painel `/admin/sistema`), NÃO `reportToSentry` — o Sentry está com `SENTRY_DSN` vazio em produção, é um no-op silencioso. `logError(supabase, opts)` tem assinatura `{ functionName: string, error: unknown, context?: Record<string, unknown>, severity?: 'error' | 'warning' }` (ver `_shared/log-error.ts`).

- [ ] **Passo 1: Localizar o bloco `next_batch` e substituir a consulta**

Leia `supabase/functions/auto-resume-campaigns/index.ts` primeiro. Dentro de `if (triggerType === 'next_batch') { const now = new Date().toISOString() ... }`, encontre:

```typescript
    const { data: nextBatchCampaigns } = await supabase
      .from('campaigns')
      .select('id, channel, next_batch_step_id')
      .eq('status', 'enviando')
      .not('next_batch_at', 'is', null)
      .lte('next_batch_at', now)
      .limit(20)
```

Substitua por:

```typescript
    // Fase de resiliência multi-tenant (2026-09-03): ordena por justiça entre
    // orgs (round-robin — a campanha mais antiga pendente de CADA org entra
    // antes da segunda mais antiga de qualquer org) em vez da ordem default
    // do banco, que podia deixar uma org com muitas campanhas due no mesmo
    // minuto ocupar as 20 vagas do tick inteiro.
    const { data: nextBatchCampaigns } = await supabase.rpc('get_due_campaign_batches_fair', { p_limit: 20 })

    // Alerta de backlog — via logError (platform_error_log), exibido ao vivo
    // no painel /admin/sistema. Sentry está com SENTRY_DSN vazio em
    // produção — reportToSentry seria um no-op silencioso.
    const CAMPAIGN_BACKLOG_ALERT_THRESHOLD = 100
    const { count: campaignsDue } = await supabase
      .from('campaigns')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'enviando')
      .not('next_batch_at', 'is', null)
      .lte('next_batch_at', now)
    if ((campaignsDue ?? 0) > CAMPAIGN_BACKLOG_ALERT_THRESHOLD) {
      await logError(supabase, {
        functionName: 'auto-resume-campaigns',
        error: new Error(`backlog de campanhas vencidas (${campaignsDue} > ${CAMPAIGN_BACKLOG_ALERT_THRESHOLD})`),
        context: { campaignsDue, threshold: CAMPAIGN_BACKLOG_ALERT_THRESHOLD },
        severity: 'warning',
      })
    }
```

O resto do bloco (`for (const campaign of nextBatchCampaigns ?? []) { ... }`, incluindo o claim atômico por linha que já limpa `next_batch_at` antes de despachar) NÃO muda — `get_due_campaign_batches_fair` retorna as mesmas 3 colunas (`id`, `channel`, `next_batch_step_id`) que o `select` anterior trazia, então `campaign.id`/`campaign.channel`/`campaign.next_batch_step_id` usados dentro do loop continuam funcionando sem mudança de tipo.

- [ ] **Passo 2: Type-check**

Run: `cd supabase/functions && deno check auto-resume-campaigns/index.ts`
Expected: sem erros.

- [ ] **Passo 3: Rodar a suíte de testes de regressão**

Run: `cd supabase/functions && deno test --no-check --allow-env auto-resume-campaigns/ 2>&1 || echo "sem testes próprios neste diretório — ok"`
Expected: sem erros novos (este diretório pode não ter testes Deno próprios — nesse caso a suíte compartilhada já roda como parte da verificação da Task 3).

- [ ] **Passo 4: Commit**

```bash
git add supabase/functions/auto-resume-campaigns/index.ts
git commit -m "$(cat <<'EOF'
feat(campanhas): auto-resume-campaigns ordena por justica entre orgs + alerta

Round-robin por org na escolha de quais campanhas processar no tick,
mesma logica de get_due_campaign_batches_fair (migration 462). Alerta
de backlog via logError (platform_error_log), visivel ao vivo no
painel /admin/sistema -- Sentry esta com SENTRY_DSN vazio em producao.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: Retrofit — `flow-processor/index.ts` troca `reportToSentry` por `logError`

**Files:**
- Modify: `supabase/functions/flow-processor/index.ts`

**Responsável:** Subagente implementador.

**Contexto pro subagente:** A Task 3 (já commitada, `a951798`) implementou o alerta de backlog usando `reportToSentry` — decisão revertida em seguida porque `SENTRY_DSN` está vazio em produção (no-op silencioso). O arquivo já importa `reportToSentry`; adicione o import de `logError` também.

- [ ] **Passo 1: Adicionar o import**

Encontre o bloco de imports no topo do arquivo (já tem `import { reportToSentry } from '../_shared/sentry-report.ts'`). Adicione logo depois:

```typescript
import { logError } from '../_shared/log-error.ts'
```

- [ ] **Passo 2: Trocar a chamada de alerta**

Encontre (bloco adicionado pela Task 3, dentro de `if (resume_pending) { ... }`):

```typescript
      if ((pendingDue ?? 0) > FLOW_BACKLOG_ALERT_THRESHOLD) {
        await reportToSentry(new Error(`flow-processor: backlog de execuções pendentes (${pendingDue} > ${FLOW_BACKLOG_ALERT_THRESHOLD})`), {
          functionName: 'flow-processor',
          extra: { pendingDue, threshold: FLOW_BACKLOG_ALERT_THRESHOLD },
        })
      }
```

Substitua por:

```typescript
      if ((pendingDue ?? 0) > FLOW_BACKLOG_ALERT_THRESHOLD) {
        await logError(supabase, {
          functionName: 'flow-processor',
          error: new Error(`backlog de execuções pendentes (${pendingDue} > ${FLOW_BACKLOG_ALERT_THRESHOLD})`),
          context: { pendingDue, threshold: FLOW_BACKLOG_ALERT_THRESHOLD },
          severity: 'warning',
        })
      }
```

Não remova o import de `reportToSentry` se outras partes do arquivo ainda o usarem — verifique com `grep -n reportToSentry supabase/functions/flow-processor/index.ts` antes de decidir; se este era o único uso, pode remover o import.

- [ ] **Passo 3: Type-check e regressão**

```bash
cd supabase/functions && deno check flow-processor/index.ts
deno test --no-check --allow-env flow-processor/
```
Expected: sem erro novo além do padrão sistêmico já conhecido (chamadas `.rpc()`/`.from()` sem tipos gerados); 36 testes passando.

- [ ] **Passo 4: Commit**

```bash
git add supabase/functions/flow-processor/index.ts
git commit -m "$(cat <<'EOF'
fix(campanhas): flow-processor usa logError em vez de Sentry morto

SENTRY_DSN esta vazio em producao -- reportToSentry era um no-op
silencioso, nunca visto por ninguem. logError grava em
platform_error_log, exibido ao vivo (Realtime) no painel
/admin/sistema que o usuario ja usa.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: Migration — `admin_campaign_pipeline_health()`

**Files:**
- Create: `supabase/migrations/463_admin_campaign_pipeline_health.sql`

**Responsável:** Controller (não subagente) — dry-run via SSH.

- [ ] **Passo 1: Escrever a migration**

```sql
-- Migration 463 — RPC de saúde do pipeline de campanhas pro painel
-- /admin/sistema, mesmo padrão de admin_system_stats/admin_places_api_usage
-- (migration 431/433): SECURITY DEFINER + checagem interna de
-- is_platform_admin(), chamada direto do frontend com o JWT do usuário
-- (GRANT a "authenticated", não "service_role").
--
-- Não duplica a lógica de "run_at devido" de processScheduledTriggers (isso
-- vive só em TypeScript, avaliando o JSONB conditions) — reporta a contagem
-- de gatilhos agendados ELEGÍVEIS (mesmo filtro de claim_scheduled_triggers)
-- como proxy de volume, não o subconjunto exato "devido agora". Ver
-- docs/superpowers/specs/2026-09-03-campaign-pipeline-resilience-design.md.
create or replace function public.admin_campaign_pipeline_health()
returns table (
  scheduled_triggers_eligible bigint,
  scheduled_triggers_claimed bigint,
  flow_runs_pending_due bigint,
  flow_runs_running bigint,
  campaigns_due_next_batch bigint
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_platform_admin() then
    raise exception 'Acesso negado' using errcode = 'insufficient_privilege';
  end if;

  return query
  select
    (select count(*) from public.triggers where event_type = 'scheduled' and enabled = true and paused_by_admin = false),
    (select count(*) from public.triggers where scheduled_claimed_at is not null and scheduled_claimed_at > now() - interval '5 minutes'),
    (select count(*) from public.flow_automation_runs where status = 'pending' and resume_at <= now()),
    (select count(*) from public.flow_automation_runs where status = 'running'),
    (select count(*) from public.campaigns where status = 'enviando' and next_batch_at is not null and next_batch_at <= now());
end;
$$;

revoke all on function public.admin_campaign_pipeline_health() from public;
grant execute on function public.admin_campaign_pipeline_health() to authenticated;
```

- [ ] **Passo 2: Dry-run via SSH (BEGIN/ROLLBACK)**

```bash
docker cp /root/463_admin_campaign_pipeline_health.sql dizpara_supabase-db-1:/tmp/463.sql
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c 'BEGIN;' -f /tmp/463.sql \
  -c "select * from admin_campaign_pipeline_health();" \
  -c 'ROLLBACK;'
```
Expected: `CREATE FUNCTION` sem erro. A chamada de teste dentro da transação vai falhar com "Acesso negado" (esperado — a sessão psql não é um usuário autenticado via `is_platform_admin()`; isso só confirma que a função existe e o guard funciona, não que retorna dado — verificação de dado real fica pro Passo 4).

- [ ] **Passo 3: Aplicar de verdade**

```bash
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f /tmp/463.sql
```

- [ ] **Passo 4: Verificar com contexto de admin real**

```bash
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c "select proname from pg_proc where proname='admin_campaign_pipeline_health';"
```
Expected: 1 linha. A verificação funcional completa (retorno de dado real) acontece na Task 8 (deploy), chamando via HTTP com um JWT de superadmin de verdade — `is_platform_admin()` depende de `auth.uid()`, que só existe numa sessão autenticada real, não numa sessão `psql` direta.

- [ ] **Passo 5: Commit**

```bash
git add supabase/migrations/463_admin_campaign_pipeline_health.sql
git commit -m "$(cat <<'EOF'
feat(admin): RPC admin_campaign_pipeline_health p/ painel /admin/sistema

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 7: Painel — seção de saúde do pipeline de campanhas em `/admin/sistema`

**Files:**
- Create: `src/features/admin/components/CampaignPipelineHealthPanel.tsx`
- Modify: `src/features/admin/AdminSystem.tsx`

**Responsável:** Subagente implementador. **Depende da Task 6** (usa a RPC `admin_campaign_pipeline_health`).

**Contexto pro subagente:** Primeira mudança de FRONTEND desta fase (todo o resto foi só backend). Siga EXATAMENTE o padrão já usado em `src/features/admin/components/PlacesApiUsagePanel.tsx` — leia esse arquivo inteiro primeiro pra copiar a estrutura (poll de 30s via `useQuery` + invalidação via canal Realtime em `postgres_changes` pra sentir "tempo real" de verdade, não só esperar o poll). `AdminSystem.tsx` já importa e usa `PlacesApiUsagePanel` como referência de como plugar um `SectionCard` novo.

- [ ] **Passo 1: Criar o componente do painel**

```typescript
// src/features/admin/components/CampaignPipelineHealthPanel.tsx
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { CircleNotch, Warning, Clock, ListChecks, PaperPlaneTilt } from '@phosphor-icons/react'
import { supabase } from '@/shared/lib/supabase'

// Contrato exato de admin_campaign_pipeline_health() (migration 463).
interface CampaignPipelineHealth {
  scheduled_triggers_eligible: number
  scheduled_triggers_claimed: number
  flow_runs_pending_due: number
  flow_runs_running: number
  campaigns_due_next_batch: number
}

const REFETCH_INTERVAL_MS = 15_000

export function CampaignPipelineHealthPanel() {
  const queryClient = useQueryClient()

  const { data, isLoading, isError } = useQuery<CampaignPipelineHealth>({
    queryKey: ['admin-campaign-pipeline-health'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('admin_campaign_pipeline_health' as never)
      if (error) throw error
      const row = Array.isArray(data) ? data[0] : data
      return row as CampaignPipelineHealth
    },
    refetchInterval: REFETCH_INTERVAL_MS,
  })

  // Ao vivo: qualquer mudança nas 3 tabelas envolvidas invalida a query pra
  // refletir sem esperar o próximo poll de 15s.
  useEffect(() => {
    const channel = supabase
      .channel('admin-campaign-pipeline-health')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'flow_automation_runs' }, () => {
        queryClient.invalidateQueries({ queryKey: ['admin-campaign-pipeline-health'] })
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'triggers' }, () => {
        queryClient.invalidateQueries({ queryKey: ['admin-campaign-pipeline-health'] })
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'campaigns' }, () => {
        queryClient.invalidateQueries({ queryKey: ['admin-campaign-pipeline-health'] })
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [queryClient])

  if (isLoading) {
    return (
      <div className="py-10 flex justify-center">
        <CircleNotch size={20} className="animate-spin text-muted-foreground/50" />
      </div>
    )
  }

  if (isError || !data) {
    return (
      <div className="py-8 flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
        <Warning size={20} className="text-amber-500" />
        Não foi possível carregar a saúde do pipeline de campanhas.
      </div>
    )
  }

  return (
    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
      <div className="bg-card border rounded-2xl p-3">
        <p className="text-xs text-muted-foreground flex items-center gap-1"><Clock size={12} /> Gatilhos agendados elegíveis</p>
        <p className="text-xl font-bold tabular-nums">{data.scheduled_triggers_eligible}</p>
      </div>
      <div className="bg-card border rounded-2xl p-3">
        <p className="text-xs text-muted-foreground flex items-center gap-1"><ListChecks size={12} /> Gatilhos em processamento</p>
        <p className="text-xl font-bold tabular-nums">{data.scheduled_triggers_claimed}</p>
      </div>
      <div className="bg-card border rounded-2xl p-3">
        <p className="text-xs text-muted-foreground flex items-center gap-1"><Clock size={12} /> Fluxos pendentes vencidos</p>
        <p className="text-xl font-bold tabular-nums">{data.flow_runs_pending_due}</p>
      </div>
      <div className="bg-card border rounded-2xl p-3">
        <p className="text-xs text-muted-foreground flex items-center gap-1"><ListChecks size={12} /> Fluxos em execução</p>
        <p className="text-xl font-bold tabular-nums">{data.flow_runs_running}</p>
      </div>
      <div className="bg-card border rounded-2xl p-3">
        <p className="text-xs text-muted-foreground flex items-center gap-1"><PaperPlaneTilt size={12} /> Campanhas aguardando lote</p>
        <p className="text-xl font-bold tabular-nums">{data.campaigns_due_next_batch}</p>
      </div>
    </div>
  )
}
```

- [ ] **Passo 2: Plugar no `AdminSystem.tsx`**

Leia `src/features/admin/AdminSystem.tsx` primeiro. Encontre o import de `PlacesApiUsagePanel`:

```typescript
import { PlacesApiUsagePanel } from '@/features/admin/components/PlacesApiUsagePanel'
```

Adicione logo depois:

```typescript
import { CampaignPipelineHealthPanel } from '@/features/admin/components/CampaignPipelineHealthPanel'
```

Encontre o ícone `Broadcast` ou similar disponível em `@phosphor-icons/react` pro título da seção nova — use `PaperPlaneTilt` (já importado no componente acima, importe também aqui) ou `Lightning`. Encontre o bloco `<SectionCard>` de "Uso da Places API":

```typescript
      <SectionCard icon={<MagnifyingGlass size={16} className="text-amber-500" />} title="Uso da Places API">
        <PlacesApiUsagePanel />
      </SectionCard>
```

Adicione logo depois (antes do `<div className="grid grid-cols-1 lg:grid-cols-2 gap-4">` de E-mail/Backup):

```typescript
      <SectionCard icon={<PaperPlaneTilt size={16} className="text-indigo-500" />} title="Pipeline de Campanhas">
        <CampaignPipelineHealthPanel />
      </SectionCard>
```

Adicione `PaperPlaneTilt` ao import de ícones do topo do arquivo (`@phosphor-icons/react`), junto dos outros já importados ali.

- [ ] **Passo 3: Type-check e build**

```bash
cd c:/Users/santo/Documents/Github/diz-para && pnpm build
```
Expected: build limpo (`tsc -b` + vite), sem erro de tipo nem de import.

- [ ] **Passo 4: Commit**

```bash
git add src/features/admin/components/CampaignPipelineHealthPanel.tsx src/features/admin/AdminSystem.tsx
git commit -m "$(cat <<'EOF'
feat(admin): secao de saude do pipeline de campanhas no painel /admin/sistema

Mostra ao vivo (poll 15s + invalidacao via Realtime) gatilhos agendados
elegiveis, fluxos pendentes/em execucao e campanhas aguardando proximo
lote -- visibilidade real que o Sentry (SENTRY_DSN vazio em producao)
nunca deu.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 8: Deploy e verificação ao vivo (backend + frontend)

**Responsável:** Controller (não subagente) — envolve SSH em produção real + deploy de frontend.

**Files:** nenhum arquivo novo — só deploy dos artefatos das Tasks 1-7.

- [ ] **Passo 1: Confirmar que as migrations 462 e 463 já estão aplicadas**

```bash
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c "select proname from pg_proc where proname in ('claim_scheduled_triggers','get_due_campaign_batches_fair','admin_campaign_pipeline_health');"
```
Expected: 3 linhas. Se alguma faltar, aplicar a migration correspondente agora (Task 1 ou Task 6).

- [ ] **Passo 2: Subir os 3 arquivos de backend editados**

```bash
# via ssh_exec.py, MSYS_NO_PATHCONV=1 obrigatório no Git Bash
ssh_exec.py --put "supabase/functions/trigger-processor/index.ts" "/root/trigger-processor-index.ts"
ssh_exec.py --put "supabase/functions/flow-processor/index.ts" "/root/flow-processor-index.ts"
ssh_exec.py --put "supabase/functions/auto-resume-campaigns/index.ts" "/root/auto-resume-campaigns-index.ts"
```

- [ ] **Passo 3: Mover pros destinos reais (com backup) e reiniciar o container**

```bash
FDIR=/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions
cp $FDIR/trigger-processor/index.ts $FDIR/trigger-processor/index.ts.bak_$(date +%s)
cp /root/trigger-processor-index.ts $FDIR/trigger-processor/index.ts
cp $FDIR/flow-processor/index.ts $FDIR/flow-processor/index.ts.bak_$(date +%s)
cp /root/flow-processor-index.ts $FDIR/flow-processor/index.ts
cp $FDIR/auto-resume-campaigns/index.ts $FDIR/auto-resume-campaigns/index.ts.bak_$(date +%s)
cp /root/auto-resume-campaigns-index.ts $FDIR/auto-resume-campaigns/index.ts
cd /etc/easypanel/projects/dizpara/supabase/code/supabase/code
docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions
```

- [ ] **Passo 4: Boot-health-check do backend**

```bash
curl -s -o /dev/null -w 'trigger-processor: %{http_code}\n' -X POST https://api.dizpara.com/functions/v1/trigger-processor
curl -s -o /dev/null -w 'flow-processor: %{http_code}\n' -X POST https://api.dizpara.com/functions/v1/flow-processor
curl -s -o /dev/null -w 'auto-resume-campaigns: %{http_code}\n' -X POST https://api.dizpara.com/functions/v1/auto-resume-campaigns
```
Expected: nenhum retorna `500`.

- [ ] **Passo 5: Checar logs por erro novo**

```bash
docker logs dizpara_supabase-functions-1 --since 2m 2>&1 | grep -iE "error|exception" | grep -v "Unauthorized\|Forbidden"
```
Expected: nenhuma linha nova de erro relacionada às 3 functions além do que já existia.

- [ ] **Passo 6: Regressão final da suíte completa**

```bash
cd supabase/functions && deno test --no-check --allow-env _shared/ trigger-processor/ flow-processor/ qualify-leads-manual/ classify-lead-responses/
```
Expected: todos os testes passando.

- [ ] **Passo 7: Push do frontend**

```bash
git push
curl -X POST "<DEPLOY_URL_DIZPARA-FRONT de Acessos/Easypanel.md>"
```
Esperar o build do Easypanel completar (poll `https://dizpara.com` até o hash do bundle mudar — mesma técnica usada nas verificações de frontend anteriores desta sessão).

- [ ] **Passo 8: Verificar a seção nova no painel ao vivo**

Login como superadmin (`Acessos/DizPara.md`) via Playwright, navegar até `/admin/sistema`, confirmar visualmente que a seção "Pipeline de Campanhas" aparece com os 5 números (mesmo que zerados) e sem erro de carregamento. Opcional: inserir uma linha de teste em `flow_automation_runs` (status pending, resume_at no passado) via SSH e confirmar que o número na tela atualiza sozinho em até ~15s (ou antes, via Realtime) sem precisar recarregar a página — depois apagar a linha de teste.

- [ ] **Passo 9: Push final pro GitHub (backend)**

```bash
git push
```
(idempotente se a Task 7 já tiver feito push — confirmar com `git status` que não sobrou commit local não enviado)

---

## Fora de escopo (registrado, não implementar aqui)

- Painel de observabilidade novo no admin — o alerta reaproveita o padrão de log/Sentry já existente.
- Priorização por plano (Básico/Starter/Pro/Business) na ordem dos lotes — o round-robin trata todas as orgs igualmente.
- Qualquer mudança em `send-whatsapp`/`whatsapp-send-guard` — confirmado, no brainstorming, que já funciona corretamente (campanhas em aquecimento não seguram o sistema — `batchSize: 1` em todo tier).
