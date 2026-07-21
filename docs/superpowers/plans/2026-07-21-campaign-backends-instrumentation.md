# Observabilidade de Campanhas — Fase 3: Instrumentação dos 4 Backends — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fazer os 4 backends de campanha (`send-whatsapp`, `send-email`, `advance-sequence`, `auto-resume-campaigns`) chamarem o helper `logCampaignEvent`/`logBatchSent` (já criado e deployado na Fase 1) em cada ponto onde já existe uma transição de estado ou notificação — sem mudar nenhum comportamento de envio/pausa/retry existente.

**Architecture:** Trabalho puramente aditivo: uma chamada `await logCampaignEvent(...)` (ou `logBatchSent`) inserida imediatamente ao lado de cada `notifications.insert()`/transição de status já existente. O helper é best-effort (nunca lança — já garantido na Fase 1), então nenhuma chamada nova pode, por construção, interromper o fluxo principal. `send-whatsapp/index.ts` tem múltiplos caminhos de código duplicados (legado single-instance, multi-instância, sequência) que se acumularam em sessões anteriores — cada evento aparece em mais de um lugar; o plano lista o padrão a inserir e a contagem exata de ocorrências (verificada via grep nesta sessão), não um por um manualmente, porque o snippet é idêntico em cada ocorrência.

**Tech Stack:** Deno (4 Edge Functions), usando o helper TypeScript já existente `supabase/functions/_shared/campaign-events.ts`.

## Global Constraints

- Nenhuma lógica de negócio pode mudar — só logging aditivo. Se uma task exigir mover, remover ou reordenar uma linha existente (além de inserir código novo ao lado), isso é escopo errado — pare e revise o plano.
- O helper já é best-effort (`logCampaignEvent`/`logBatchSent` nunca lançam, confirmado na Fase 1) — NÃO envolver as chamadas novas em `try/catch` extra, seria redundante.
- `campaign_started` só deve disparar na transição de `status !== 'enviando'` para `'enviando'` (início real), não em toda invocação subsequente do mesmo lote.
- `batch_sent` (via `logBatchSent`) deve refletir sent/failed/duração REAIS do lote processado nesta invocação — medir com `Date.now()` no início do processamento do lote e no ponto de log.
- Deploy de Edge Functions no self-hosted é 100% manual via SSH (SFTP + restart do container `functions`, runbook em `Acessos/Servidor VPS.md`) — qualquer deploy real precisa de confirmação explícita do usuário antes de executar.
- Nunca disparar campanha real para leads reais para testar — verificação funcional usa dados de teste (org `1ebf2337-4e4e-4180-839b-3da2a7218f77`), removidos ao final.

---

### Task 1: Instrumentar `send-whatsapp/index.ts`

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts`

**Interfaces:**
- Consumes: `logCampaignEvent`/`logBatchSent` de `../_shared/campaign-events.ts` (Fase 1).

Este arquivo tem 3 caminhos de código (legado single-instance ~linhas 1450-1975, multi-instância ~linhas 700-1450, sequência inicial ~linhas 340-360) que se acumularam ao longo de sessões anteriores — cada evento abaixo tem MAIS DE UMA ocorrência. Para cada evento, o step lista: o padrão de busca (grep), a contagem exata confirmada nesta sessão, e o snippet a inserir imediatamente depois de cada ocorrência do padrão. **Aplique o snippet em TODAS as ocorrências listadas — confirme a contagem antes e depois com o mesmo grep.**

- [ ] **Step 1: Adicionar o import**

No topo do arquivo, junto aos outros imports de `_shared` (linhas 1-8):

```typescript
import { logCampaignEvent, logBatchSent } from '../_shared/campaign-events.ts'
```

- [ ] **Step 2: `campaign_started`**

Padrão: `if (campaign.status !== 'enviando') {` — **2 ocorrências** (confirmadas via grep: linhas 491 e 589). Em cada uma, o bloco já existente é:

```typescript
    if (campaign.status !== 'enviando') {
      await supabase.from('campaigns').update({
        status: 'enviando',
        // ...(resto do update já existente, varia entre as duas ocorrências)
      }).eq('id', campaign_id)
```

Adicione IMEDIATAMENTE DEPOIS do `.eq('id', campaign_id)` desse update (ainda dentro do mesmo bloco `if`), antes do `} else {` que já existe em ambos os casos:

```typescript
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_started',
      })
```

- [ ] **Step 3: `campaign_completed`**

Padrão: `status: 'concluida',\n      completed_at: new Date().toISOString(),` dentro de um `.update()` em `campaigns` — **6 ocorrências** (confirmadas via grep de `status: 'concluida'`: linhas ~476, ~1196, ~1339, ~1379, ~1933, ~1966). Em cada ocorrência, logo depois do `.eq(...)` que fecha esse update (e, quando existir, depois da chamada a `insertCompletionNotification(...)` que normalmente vem a seguir), adicione:

```typescript
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_completed', severity: 'success',
      })
```

Cuidado: em 2 dessas ocorrências a variável local não se chama `campaign_id` no escopo imediato (ex: dentro de um bloco que já usa `campaign.id` diretamente por estar fora do parâmetro `campaign_id` da função principal, como no early-return de campanha expirada por `end_at`) — confira o nome exato da variável em cada ponto antes de inserir (`campaign_id` é o parâmetro da função em todos os pontos vistos nesta sessão; se algum ponto usar `campaign.id` em vez disso, use `campaign.id` nesse ponto específico para não introduzir uma variável inexistente).

- [ ] **Step 4: pausas com motivo — `paused_daily_limit`, `paused_rate_limit`, `paused_no_engagement`**

Três padrões distintos, um por motivo:

`pause_reason: 'daily_limit'` (linha 512, dentro de `.update({ status: 'pausada', pause_reason: 'daily_limit' })`) — **1 ocorrência de pausa real** (há uma 2ª menção na linha ~1864 mas é dentro de um objeto `next_batch_at`/reagendamento que não pausa via este arquivo diretamente — confirmar ao ler se é de fato uma pausa nova ou só um campo de leitura; só instrumentar pausas reais, ou seja, updates que setam `status: 'pausada'` junto). Depois do `.eq('id', campaign_id)` desse update:

```typescript
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, eventType: 'paused_daily_limit', severity: 'warning',
    })
```

`pause_reason: 'no_engagement'` (linha 569) — **1 ocorrência**. Mesmo padrão, `eventType: 'paused_no_engagement'`.

`pause_reason: 'rate_limit'` (linha 1738, dentro de `.update({ status: 'pausada', pause_reason: 'rate_limit', next_batch_at: autoResumeAt })`) — **1 ocorrência**. Mesmo padrão, `eventType: 'paused_rate_limit'`.

- [ ] **Step 5: `circuit_breaker_tripped`**

Padrão: `pause_reason: 'error', consecutive_failures: consecFailures` (linha 1759, dentro do bloco que já tem o comentário `// ── Circuit-breaker de saúde do número ───`) — **1 ocorrência** (distinta das outras 3 ocorrências de `pause_reason: 'error'` nas linhas 1420/1441/1709, que são do caminho de instância desconectada — ver Step 7, não confundir). Logo depois do `.eq('id', campaign_id)` desse update específico, e antes do `notifications.insert` que já existe ali:

```typescript
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, eventType: 'circuit_breaker_tripped', severity: 'error',
      metadata: { consecutive_failures: consecFailures },
    })
```

- [ ] **Step 6: `rest_pause_scheduled`**

Padrão: chamada a `maybeScheduleRest(supabase, campaign_id, ...)` cujo retorno é truthy — **2 ocorrências** (linhas ~1220 e ~1885, ambas seguidas de um `console.log('[send-whatsapp...] pausa de descanso agendada')` ou equivalente). No bloco `if` que trata o retorno truthy dessa chamada (o mesmo bloco onde está o `console.log` de "pausa de descanso agendada"), adicione a chamada de log junto:

```typescript
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'rest_pause_scheduled',
      })
```

- [ ] **Step 7: `engagement_sentinel_tripped`**

Padrão: bloco que atualiza `pause_reason: 'no_engagement'` já coberto no Step 4 acima (é o MESMO ponto — a sentinela de engajamento É o mecanismo que pausa com esse motivo). Não duplicar: o evento `paused_no_engagement` do Step 4 já cobre este caso. Adicionar aqui apenas o metadata específico da sentinela nesse MESMO ponto (linha 569), enriquecendo a chamada já inserida no Step 4:

```typescript
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, eventType: 'paused_no_engagement', severity: 'warning',
      metadata: { sentinel_baseline_sent: sentinelCampaign?.sentinel_baseline_sent ?? null },
    })
```

(Esta chamada SUBSTITUI a versão simples do Step 4 apenas neste ponto específico da sentinela — as outras 2 pausas do Step 4, `daily_limit` e `rate_limit`, ficam sem esse metadata extra, que não se aplica a elas.)

- [ ] **Step 8: `instance_disconnected`**

Padrão: `.update({ status: 'disconnected' })` em `whatsapp_instances` — **5 ocorrências totais** (linhas 767, 1039, 1417, 1438, 1706), mas só as que também pausam a campanha (`pause_reason: 'error'` no mesmo bloco, junto com o `.update` da instância) representam o evento de nível de campanha que interessa aqui — confirmadas nas linhas 1417/1438/1706 (as 3 que coincidem com as ocorrências de `pause_reason: 'error'` do Step 5's contexto de instância desconectada, distintas do circuit breaker). Nessas 3 ocorrências, logo depois do `.eq('id', campaign_id)` do update de `campaigns` correspondente:

```typescript
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'instance_disconnected', severity: 'error',
      })
```

As outras 2 ocorrências (linhas 767 e 1039) marcam a instância como desconectada mas NÃO pausam a campanha nesse mesmo ponto (fazem parte de um fluxo de detecção por-instância no modo multi) — não instrumentar essas 2 com evento de campanha; ler o código ao redor pra confirmar essa distinção antes de decidir.

- [ ] **Step 9: `batch_sent`**

No início da função principal (logo depois de `const supabase = createClient(...)` ou do carregamento da campanha, o ponto mais cedo em que faz sentido cronometrar o processamento do lote), adicione:

```typescript
  const batchStartedAt = Date.now()
```

E, em cada um dos pontos onde a função já vai finalizar retornando uma resposta de sucesso do lote processado (ou seja, os `return new Response(JSON.stringify({ sent, failed, ... }))` que indicam fim normal de processamento de lote — não os `return` de erro/circuit-breaker já instrumentados nos steps anteriores), adicione imediatamente antes do `return`:

```typescript
  await logBatchSent(supabase, {
    campaignId: campaign_id, orgId: campaign.org_id, sent, failed, durationMs: Date.now() - batchStartedAt,
  })
```

Ler o arquivo para identificar os pontos de retorno de fim-de-lote normal (distintos dos retornos de erro/abort já tratados) antes de aplicar — não adicionar em retornos que já têm um evento mais específico (circuit breaker, rate limit, instância desconectada já cobrem seu próprio caso; `batch_sent` é para o caminho "processou e vai continuar ou terminou normalmente").

- [ ] **Step 10: `deno check`**

Run: `deno check supabase/functions/send-whatsapp/index.ts`
Expected: mesma contagem de erros pré-existentes de antes desta task (nenhum erro NOVO introduzido pelas linhas adicionadas) — confirmar comparando com uma execução do mesmo comando antes de começar esta task.

- [ ] **Step 11: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "feat(observability): instrumenta send-whatsapp com logCampaignEvent/logBatchSent"
```

---

### Task 2: Instrumentar `send-email/index.ts`

**Files:**
- Modify: `supabase/functions/send-email/index.ts`

**Interfaces:**
- Consumes: `logCampaignEvent`/`logBatchSent` de `../_shared/campaign-events.ts`; a instrumentação do circuit breaker já sabe exatamente onde ficam `consecFailures`/`CIRCUIT_BREAKER_THRESHOLD` (Fase 2, commit `46cd818`).

- [ ] **Step 1: Adicionar o import**

Junto aos imports existentes no topo do arquivo:

```typescript
import { logCampaignEvent, logBatchSent } from '../_shared/campaign-events.ts'
```

- [ ] **Step 2: `campaign_started`**

Ler o arquivo ao redor da linha ~243 (`await supabase.from('campaigns').update({ status: 'enviando', ... })`, ponto onde a campanha de e-mail começa a rodar). Confirmar se esse update já tem uma guarda equivalente a `if (campaign.status !== 'enviando')` (ao contrário do WhatsApp, o e-mail pode não ter essa guarda explícita — confirmar lendo o código real antes de decidir onde inserir, para não disparar `campaign_started` em toda invocação de um lote já em andamento). Inserir a chamada só no caminho que representa o INÍCIO real:

```typescript
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_started',
    })
```

- [ ] **Step 3: `campaign_completed`**

Padrão: bloco que atualiza `status: 'concluida', completed_at: new Date().toISOString()` em `campaigns` (visto nesta sessão em `send-email/index.ts` por volta da linha 831, dentro do `else if (!step_id)` que marca campanha simples como concluída). Depois do `.eq('id', campaign_id)` desse update e do `notifications.insert` que já existe ali:

```typescript
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, eventType: 'campaign_completed', severity: 'success',
    })
```

Ler o arquivo pra confirmar se há mais de uma ocorrência desse padrão (ex: um caminho equivalente para o fim de step de sequência, no bloco `else if (step_id)` mais abaixo) — se houver, aplicar o mesmo snippet lá também.

- [ ] **Step 4: pausas com motivo — `paused_daily_limit`, `paused_rate_limit`**

Padrão `pause_reason: 'daily_limit'` (bloco visto nesta sessão por volta da linha 804-808, dentro do `if (hitDailyLimit)`) — depois do `.eq('id', campaign_id)` e do `notifications.insert`:

```typescript
    await logCampaignEvent(supabase, {
      campaignId: campaign_id, orgId: campaign.org_id, eventType: 'paused_daily_limit', severity: 'warning',
    })
```

Padrão `pause_reason: 'rate_limit'` (bloco visto nesta sessão por volta da linha 735-740, dentro do `if (rateLimited)`) — mesmo padrão, `eventType: 'paused_rate_limit'`.

(Não existe sentinela de engajamento nem pausa por `no_engagement` no e-mail — fora de escopo, ver spec.)

- [ ] **Step 5: `circuit_breaker_tripped`**

Padrão: o bloco adicionado na Fase 2 (commit `46cd818`), com o comentário `// ── Circuit-breaker de saúde da conta SMTP ─────`. Logo depois do `.eq('id', campaign_id)` desse update e antes do `notifications.insert` que a Fase 2 já adicionou ali:

```typescript
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'circuit_breaker_tripped', severity: 'error',
        metadata: { consecutive_failures: consecFailures },
      })
```

- [ ] **Step 6: `hard_bounce_detected`**

Padrão: bloco `unsubscribed_reason: 'hard_bounce'` dentro do `catch (err)` do loop de envio (visto nesta sessão nas linhas ~698-706, específico do e-mail — não existe equivalente no WhatsApp). Depois do `.eq('id', recipient.lead_id)` desse update (dentro do mesmo `if` que verifica `hbErr`):

```typescript
      await logCampaignEvent(supabase, {
        campaignId: campaign_id, orgId: campaign.org_id, eventType: 'hard_bounce_detected', severity: 'info',
        metadata: { lead_id: recipient.lead_id },
      })
```

- [ ] **Step 7: `batch_sent`**

Mesmo padrão do Step 9 da Task 1 (send-whatsapp): adicionar `const batchStartedAt = Date.now()` no início da função (antes do loop de envio) e `await logBatchSent(supabase, { campaignId: campaign_id, orgId: campaign.org_id, sent, failed, durationMs: Date.now() - batchStartedAt })` em cada `return` de fim-de-lote normal (não nos retornos de erro/circuit-breaker/rate-limit já instrumentados nos steps anteriores).

- [ ] **Step 8: `deno check`**

Run: `deno check supabase/functions/send-email/index.ts`
Expected: mesma contagem de erros pré-existentes confirmada na Fase 2 (10 erros pré-existentes, nenhum novo).

- [ ] **Step 9: Commit**

```bash
git add supabase/functions/send-email/index.ts
git commit -m "feat(observability): instrumenta send-email com logCampaignEvent/logBatchSent"
```

---

### Task 3: Instrumentar `advance-sequence/index.ts`

**Files:**
- Modify: `supabase/functions/advance-sequence/index.ts`

**Interfaces:**
- Consumes: `logCampaignEvent` de `../_shared/campaign-events.ts`.

Este arquivo é pequeno (295 linhas) e sem duplicação — cada evento tem exatamente 1 ou 2 ocorrências claras. Todo o arquivo opera dentro de `processStep(supabase, step)`, com `step.id`/`step.campaign_id`/`step.org_id`/`step.step_order` sempre em escopo — usar esses nomes exatos.

- [ ] **Step 1: Adicionar o import**

```typescript
import { logCampaignEvent, logBatchSent } from '../_shared/campaign-events.ts'
```

- [ ] **Step 2: `step_started`**

No bloco que confirma o claim do step (depois de `if (!claimed?.length) { return }`, ou seja, já sabemos que ESTE processo pegou o step com sucesso), adicione:

```typescript
  await logCampaignEvent(supabase, {
    campaignId: step.campaign_id, orgId: step.org_id, stepId: step.id, eventType: 'step_started',
    metadata: { step_order: step.step_order },
  })
```

- [ ] **Step 3: `step_skipped`**

Duas ocorrências, mesmo padrão de `status: 'skipped'`:

Primeira (linha ~80, quando não há nenhum recipient elegível na raiz):
```typescript
  if (!allRecipients?.length) {
    await supabase.from('campaign_steps').update({ status: 'skipped', completed_at: new Date().toISOString() }).eq('id', step.id)
    await logCampaignEvent(supabase, {
      campaignId: step.campaign_id, orgId: step.org_id, stepId: step.id, eventType: 'step_skipped',
      metadata: { step_order: step.step_order, reason: 'no_recipients' },
    })
    return
  }
```

Segunda (linha ~161, quando o filtro de `delay_condition` elimina todos os leads elegíveis):
```typescript
  if (!eligibleLeadIds.length) {
    await supabase.from('campaign_steps')
      .update({ status: 'skipped', completed_at: new Date().toISOString() })
      .eq('id', step.id)
    await logCampaignEvent(supabase, {
      campaignId: step.campaign_id, orgId: step.org_id, stepId: step.id, eventType: 'step_skipped',
      metadata: { step_order: step.step_order, reason: 'no_eligible_leads', delay_condition: step.delay_condition },
    })
    return
  }
```

- [ ] **Step 4: `step_failed`**

Padrão: bloco onde `newRetryCount >= MAX_STEP_RETRIES` (linha ~209-224, dentro do `if (invokeError)`). Depois da chamada a `notifications.insert(...)` que já existe ali (dentro do `if (campaignInfo)`), mas fora desse `if` (para logar mesmo que `campaignInfo` seja null):

```typescript
    if (newRetryCount >= MAX_STEP_RETRIES) {
      await supabase.from('campaign_steps')
        .update({ status: 'error', started_at: null, retry_count: newRetryCount })
        .eq('id', step.id)
      const { data: campaignInfo } = await supabase
        .from('campaigns').select('name, org_id').eq('id', step.campaign_id).single()
      if (campaignInfo) {
        await supabase.from('notifications').insert({
          org_id: campaignInfo.org_id,
          title: `Erro na campanha "${campaignInfo.name}"`,
          body: `O passo ${step.step_order} da sequência falhou ${MAX_STEP_RETRIES} vezes seguidas e foi interrompido. Verifique as conexões de WhatsApp/e-mail em Conexões e retome a campanha.`,
          type: 'error',
          link: `/campaigns/${step.campaign_id}`,
        })
      }
      await logCampaignEvent(supabase, {
        campaignId: step.campaign_id, orgId: step.org_id, stepId: step.id, eventType: 'step_failed', severity: 'error',
        metadata: { step_order: step.step_order, retry_count: newRetryCount, error: invokeError.message },
      })
      console.error(`[advance-sequence] step ${step.id} marcado como error após ${MAX_STEP_RETRIES} tentativas`)
    } else {
```

- [ ] **Step 5: `step_completed`**

Padrão: bloco `status: 'completed'` (linha ~252-259, dentro do `if (!stillPending || stillPending === 0)`). Depois do `.eq('status', 'running')` que fecha esse update:

```typescript
    await supabase.from('campaign_steps')
      .update({
        status: 'completed',
        completed_at: new Date().toISOString(),
        total_sent: realSent ?? 0,
      })
      .eq('id', step.id)
      .eq('status', 'running')

    await logCampaignEvent(supabase, {
      campaignId: step.campaign_id, orgId: step.org_id, stepId: step.id, eventType: 'step_completed', severity: 'success',
      metadata: { step_order: step.step_order, total_sent: realSent ?? 0 },
    })
```

- [ ] **Step 6: `campaign_completed` (sequência completa)**

Padrão: bloco `status: 'concluida'` (linha ~274-277, dentro do `if (pendingOrRunning === 0)`, quando todos os steps da sequência terminaram). Depois do `.eq('status', 'enviando')` que fecha esse update:

```typescript
      await supabase.from('campaigns').update({
        status: 'concluida',
        completed_at: new Date().toISOString(),
      }).eq('id', step.campaign_id).eq('status', 'enviando')

      await logCampaignEvent(supabase, {
        campaignId: step.campaign_id, orgId: step.org_id, eventType: 'campaign_completed', severity: 'success',
      })
```

- [ ] **Step 7: `deno check`**

Run: `deno check supabase/functions/advance-sequence/index.ts`
Expected: sem erros (arquivo pequeno, tipos já bem definidos — se houver algum erro pré-existente, confirmar que não é novo).

- [ ] **Step 8: Commit**

```bash
git add supabase/functions/advance-sequence/index.ts
git commit -m "feat(observability): instrumenta advance-sequence com logCampaignEvent"
```

---

### Task 4: Instrumentar `auto-resume-campaigns/index.ts`

**Files:**
- Modify: `supabase/functions/auto-resume-campaigns/index.ts`

**Interfaces:**
- Consumes: `logCampaignEvent` de `../_shared/campaign-events.ts`.

Este é o watchdog (migration `209_watchdog_stuck_campaigns.sql`, invocado via `trigger: 'watchdog'` no body) — hoje 100% invisível, só `console.log`/`reportToSentry`. Único ponto a instrumentar: `watchdog_intervened`.

- [ ] **Step 1: Adicionar o import**

```typescript
import { logCampaignEvent } from '../_shared/campaign-events.ts'
```

- [ ] **Step 2: `watchdog_intervened`**

Padrão: o bloco `if (rescheduled) { ... }` dentro do loop `for (const c of stuck ?? [])` (linhas ~89-103). Adicione a chamada de log junto ao `notifications.insert` e `reportToSentry` que já existem ali:

```typescript
      if (rescheduled) {
        console.log(`[watchdog] campanha ${c.id} reagendada (estava travada em enviando)`)
        // Alertar org sobre campanha travada + reportar ao Sentry
        await supabase.from('notifications').insert({
          org_id: c.org_id,
          title: `Campanha travada — retomada automaticamente`,
          body: `Uma campanha ficou parada por mais de 13 minutos sem avançar. O sistema a reagendou automaticamente. Se o problema persistir, pause e retome manualmente.`,
          type: 'warning',
          link: `/campaigns/${c.id}`,
        }).catch((e: Error) => console.warn('[watchdog] falha ao inserir notificação:', e.message))
        await reportToSentry(
          new Error(`[watchdog] campanha ${c.id} travada em status=enviando sem next_batch_at por >13min`),
          { functionName: 'auto-resume-campaigns', orgId: c.org_id, extra: { campaign_id: c.id, trigger: 'watchdog' } },
        )
        await logCampaignEvent(supabase, {
          campaignId: c.id, orgId: c.org_id, eventType: 'watchdog_intervened', severity: 'warning',
          message: 'Campanha travada em "enviando" sem próximo lote por mais de 13 minutos — reagendada automaticamente.',
        })
      }
```

- [ ] **Step 3: `deno check`**

Run: `deno check supabase/functions/auto-resume-campaigns/index.ts`
Expected: sem erros novos.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/auto-resume-campaigns/index.ts
git commit -m "feat(observability): instrumenta auto-resume-campaigns (watchdog_intervened)"
```

---

### Task 5: Revisões dedicadas

**Files:**
- Nenhum arquivo novo — revisão dos diffs das Tasks 1-4.

- [ ] **Step 1: Revisão opus de `send-whatsapp/index.ts` (Task 1)**

Pontos a confirmar: (a) todas as ocorrências listadas em cada step foram de fato cobertas (contagem via grep antes/depois bate); (b) nenhuma linha de lógica de negócio existente foi alterada, só inserções; (c) nenhuma chamada nova está em um caminho que roda ANTES do `return`/pausa correspondente (ordem correta: primeiro a ação real, depois o log); (d) `campaign_id`/`campaign.org_id` usados são os nomes reais em escopo em cada ponto, não placeholders.

- [ ] **Step 2: Revisão opus de `send-email/index.ts` (Task 2)**

Mesmos 4 pontos do Step 1, adaptados a este arquivo. Atenção extra ao Step 2 desta task (campaign_started) — como o e-mail pode não ter a mesma guarda explícita do WhatsApp, confirmar que o implementador não introduziu um `campaign_started` duplicado a cada invocação de lote.

- [ ] **Step 3: Revisão sonnet de `advance-sequence/index.ts` e `auto-resume-campaigns/index.ts` (Tasks 3-4)**

Mesmos princípios, nível de revisão padrão (arquivos menores e sem duplicação, risco menor).

Para qualquer achado Critical/Important nas 3 revisões: dispatch de fix subagent + re-revisão antes de seguir pra Task 6.

---

### Task 6: Deploy guiado dos 4 arquivos

**Files:**
- Nenhum arquivo novo — deploy manual via SSH (mesmo runbook já usado nas Fases 1-2).

- [ ] **Step 1: Confirmar com o usuário antes de tocar em produção**

Deploy real de 4 Edge Functions, incluindo as 2 mais críticas do produto.

- [ ] **Step 2: Upload via SFTP (backup remoto antes de cada sobrescrita) e restart único do container**

```bash
# Para cada um dos 4 arquivos: cp remoto -> .bak_pre_observability antes de sobrescrever,
# depois SFTP do arquivo atualizado. Um único restart do container functions no final
# (não precisa reiniciar 4 vezes).
docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions
```

- [ ] **Step 3: Smoke test dos 4 endpoints**

```bash
curl -s -o /dev/null -w "%{http_code}" -X POST https://supabase.vnone.com.br/functions/v1/send-whatsapp
curl -s -o /dev/null -w "%{http_code}" -X POST https://supabase.vnone.com.br/functions/v1/send-email
curl -s -o /dev/null -w "%{http_code}" -X POST https://supabase.vnone.com.br/functions/v1/advance-sequence
curl -s -o /dev/null -w "%{http_code}" -X POST https://supabase.vnone.com.br/functions/v1/auto-resume-campaigns
```

Expected: `401` nos 4 (sem token/auth — prova que nenhum carregou com erro de import/sintaxe).

- [ ] **Step 4: Verificar logs por erro novo**

```bash
docker logs dizpara_supabase-functions-1 --tail=100
```

Expected: nenhum erro novo relacionado a estes 4 arquivos (o ruído conhecido do `auto-resume-campaign` "worker boot error" já é documentado como pré-existente e não relacionado).

---

### Task 7: Verificação funcional real + ledger

**Files:**
- Modify: `.superpowers/sdd/progress.md`

- [ ] **Step 1: Confirmar que eventos aparecem via SQL (dados de teste)**

Criar uma campanha de teste (org `1ebf2337-4e4e-4180-839b-3da2a7218f77`), invocar manualmente uma das funções instrumentadas contra ela (ou simular diretamente via SQL o estado que geraria o evento, dependendo do que for seguro), e confirmar via `SELECT * FROM campaign_events WHERE campaign_id = '<id>'` que pelo menos um evento de cada tipo esperado aparece. Deletar a campanha e os eventos de teste ao final.

- [ ] **Step 2: Registrar no ledger**

```
## Observabilidade de Campanhas — Fase 3 (Instrumentação dos 4 backends)
Task 1: complete (commit <hash>, review opus Approved) - send-whatsapp instrumentado (campaign_started, campaign_completed, 3 tipos de pausa, circuit_breaker_tripped, rest_pause_scheduled, engagement_sentinel_tripped, instance_disconnected, batch_sent)
Task 2: complete (commit <hash>, review opus Approved) - send-email instrumentado (campaign_started, campaign_completed, 2 tipos de pausa, circuit_breaker_tripped, hard_bounce_detected, batch_sent)
Task 3: complete (commit <hash>, review sonnet Approved) - advance-sequence instrumentado (step_started, step_completed, step_failed, step_skipped, campaign_completed)
Task 4: complete (commit <hash>, review sonnet Approved) - auto-resume-campaigns instrumentado (watchdog_intervened)
Task 6: complete - deploy dos 4 arquivos via SSH, smoke test 401 limpo nos 4, logs sem erro novo
Task 7: complete - eventos confirmados via SQL com dados de teste
FASE 3: 6/6 tasks completas (Task 5 era so revisao, sem commit proprio).
```

## Self-Review

**Cobertura da spec:** todos os event_types da taxonomia definida na spec para os 4 backends estão cobertos: `campaign_started`/`campaign_completed`/`paused_*`/`batch_sent` (Tasks 1-2), `step_*` (Task 3), `watchdog_intervened` (Task 4). Único gap intencional: `campaign_paused_by_user`/`campaign_resumed` (ações do usuário, não dos backends automáticos) e `warmup_limit_hit` (não tem seu próprio pause_reason distinto no código atual — o warmup já reusa `daily_limit`, coberto) ficam fora desta fase por não serem transições que os 4 backends fazem sozinhos — se a Fase 4 (frontend) precisar desses dois eventos, adicioná-los onde o botão "Pausar"/"Retomar" já existe no frontend seria o lugar natural, fora do escopo de "instrumentar backends".

**Placeholders:** nenhum "TBD" — todo snippet é código real com nomes de variável confirmados por leitura direta do arquivo nesta sessão (`campaign_id`, `campaign.org_id`, `step.campaign_id`, `step.org_id`, `step.id`, `c.id`, `c.org_id`).

**Consistência:** `logCampaignEvent`/`logBatchSent` usados com a assinatura exata definida na Fase 1 (`campaignId`/`orgId`/`eventType`/`severity?`/`message?`/`stepId?`/`metadata?`) em todas as 4 tasks, sem divergência de nome de campo.

**Honestidade sobre duplicação:** `send-whatsapp/index.ts` tem ocorrências múltiplas e ligeiramente distintas por caminho de código (legado/multi/sequência) — o plano dá o padrão + contagem verificada em vez de fingir que é um único ponto, e instrui o implementador a confirmar a contagem via grep antes/depois em vez de confiar em memória. Isso é mais honesto do que hand-escrever 20 diffs quase-idênticos que ficariam desatualizados na primeira mudança de linha.
