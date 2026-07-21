# Observabilidade de Campanhas — Métricas, Erros e Log de Eventos — Design

## Contexto

As telas de campanha (`src/pages/CampaignDetail.tsx` e `src/pages/Campaigns.tsx`) hoje mostram apenas o **estado atual** de uma campanha (status, contadores de enviado/falhou, motivo de pausa atual) — não existe nenhum **histórico cronológico** de eventos (quando pausou, por quê, quando retomou, quando um lote foi enviado, quando a sentinela/circuit-breaker disparou). O usuário quer melhorar essas duas telas de forma abrangente, cobrindo tanto o acompanhamento em tempo real de campanhas rodando quanto a análise histórica de campanhas concluídas, para **todos os tipos de campanha** (email simples, WhatsApp single/multi-instância, sequências multi-etapa).

Decisões validadas com o usuário (via AskUserQuestion, processo brainstorming/plan-mode):
1. Ambos os focos importam igualmente — tempo real e histórico.
2. Quer um log de eventos cronológico de verdade (não só o estado atual bem exibido) — aceita que isso exige uma tabela nova e instrumentar vários pontos do backend.
3. Nivelar o backend do e-mail ao mesmo patamar operacional do WhatsApp (que já tem warm-up, circuit breaker, pausas de descanso e sentinela de engajamento — construídos numa sessão anterior). Hoje o e-mail só pausa por `daily_limit`/`rate_limit`; falhas consecutivas não pausam nada, só o hard-bounce individual desativa o lead (LGPD).

Este é um projeto do mesmo porte (ou maior) que o anti-ban do WhatsApp feito anteriormente nesta sessão — mesma disciplina de execução: spec → planos por fase → subagent-driven-development.

## Fatos verificados no código

- Erros já têm uma taxonomia completa em `src/lib/recipientErrorMeta.tsx` (`RecipientErrorKind`: 5 tipos WhatsApp, 9 email, 4 compartilhados) com label/ícone/tom/dica de ação por tipo — reusar integralmente, não recriar.
- Agregação de falhas por tipo já existe, mas só no cliente: `CampaignDetail.tsx:564-570` reduz o array de `campaign_recipients` já carregado (limite de 3000 linhas, com aviso próprio no código de que taxas ficam subestimadas acima disso). Não existe RPC de `GROUP BY error_kind` no banco.
- `campaign_recipients` tem colunas reais que o tipo TS não reflete totalmente: `claimed_at` (mig. 056), `retry_count`/`retry_after` (210/216), `attempted_at` (225), status `'pulado'` (238), `replied_at` (262) — confirmar contra as migrations, não confiar só em `database.ts`.
- `campaigns.consecutive_failures` já existe (migration 117, nome genérico, não específico de WhatsApp) — reusável direto pro circuit breaker do e-mail, sem migration nova pra essa coluna.
- `send-email/index.ts`: loop de até 50 destinatários por invocação (linhas ~524-710); não tem circuit breaker nem sentinela; hard bounce só desativa o lead individual (`unsubscribed_reason='hard_bounce'`).
- `send-whatsapp/index.ts`: já insere `notifications` em cada pausa/erro (rest pause, daily_limit, sentinela, circuit breaker, instância desconectada) — esses são alertas transientes (sino de notificação), não um histórico persistido e consultável por campanha.
- `advance-sequence/index.ts`: quando um step falha após `MAX_STEP_RETRIES`, isso só vai pro `console.error` (linha ~224) — invisível pro usuário, nenhuma razão persistida.
- Watchdog de campanhas travadas (`auto-resume-campaigns` via cron migration 209): reativa campanhas presas em `enviando` há >30min sem `next_batch_at` — hoje 100% invisível, sem notificação nem log.
- `campaign_stats()` RPC (migration 107) só dá totais agregados da org inteira (`total`, `concluidas`, `totalEnviados`, `totalFailed`) — nenhuma RPC por-campanha existe hoje.
- `recharts` já é dependência do projeto (usado em `src/components/analytics/*` e `src/components/charts/LazyCharts.tsx`) mas não é usado em nenhuma tela de campanha — nenhum gráfico existe hoje nessas duas páginas, tudo é texto/barra de progresso via divs.
- Não existe tabela de eventos: existe `org_activity_log` (migration 170), mas é escopo de auditoria de Settings (role-gated a owner/admin, retenção de 90 dias), consumida só por `ActivityLogSection.tsx` — não é o lugar certo pra um histórico de campanha que qualquer membro da org deveria poder ver.
- RLS de `campaign_recipients` usa join até `campaigns.org_id` (não tem `org_id` direto na tabela) — mesmo padrão a seguir pra RPCs novas.

## Decisão de arquitetura

### Tabela nova: `campaign_events` (não reusar `org_activity_log`)

```sql
CREATE TABLE public.campaign_events (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  campaign_id  uuid        NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  org_id       uuid        NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  step_id      uuid        REFERENCES public.campaign_steps(id) ON DELETE SET NULL,
  event_type   text        NOT NULL,
  severity     text        NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'error', 'success')),
  message      text,
  metadata     jsonb       NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now()
);
-- índices: (campaign_id, created_at DESC), (org_id, created_at DESC), (campaign_id, event_type)
-- RLS: SELECT para authenticated com org_id = my_org_id() (mesmo padrão de campaign_recipients);
-- sem policy de INSERT/UPDATE/DELETE — só service_role escreve (Edge Functions + RPCs SECURITY DEFINER).
```

`org_id` denormalizado na própria linha (evita join a cada leitura da timeline, mesmo padrão já usado em `error_kind` denormalizado em `campaign_recipients`). `event_type` é `text` livre (sem enum/CHECK fechado), seguindo a convenção do projeto (`pause_reason`, `status` também são `text`) — permite adicionar tipos novos sem migration.

**Taxonomia de eventos** (cobre os dois canais + sequências):
- Ciclo de vida: `campaign_started`, `campaign_completed`, `campaign_paused_by_user`, `campaign_resumed`
- Pausas com motivo: `paused_daily_limit`, `paused_rate_limit`, `paused_error`, `paused_no_engagement`
- Execução: `batch_sent` (`metadata: {sent, failed, duration_ms}` — um por invocação, não por destinatário)
- WhatsApp: `rest_pause_scheduled`, `circuit_breaker_tripped`, `engagement_sentinel_tripped`, `instance_disconnected`, `warmup_limit_hit`
- Email: `hard_bounce_detected` (informativo, não pausa a campanha)
- Sequência: `step_started`, `step_completed`, `step_failed` (`metadata: {step_order, retry_count, error}`), `step_skipped`
- Sistema: `watchdog_intervened`

### Helper compartilhado: `supabase/functions/_shared/campaign-events.ts`

`logCampaignEvent(supabase, { campaignId, orgId, eventType, severity?, message?, stepId?, metadata? })` — mesmo estilo de `_shared/warmup.ts`/`_shared/send-errors.ts`, best-effort (nunca lança, só `console.warn` em falha — mesma filosofia dos `notifications.insert` já existentes). Mais um wrapper fino `logBatchSent(...)` pro caso de maior volume. Cada chamada é uma linha extra ao lado de cada `notifications.insert` já existente — não é uma reescrita de controle de fluxo.

### RPC nova: `campaign_error_breakdown(p_campaign_id uuid)`

Mesmo padrão de `campaign_stats()` (migration 107): `LANGUAGE sql STABLE SECURITY DEFINER`, `GROUP BY error_kind` real no banco, org-scoped via join a `campaigns.org_id = my_org_id()`. Substitui a agregação client-side capada em 3000 linhas por uma contagem real e completa.

### Paridade de circuit breaker no e-mail

Reusa `campaigns.consecutive_failures` (já existe, migration 117 — sem migration nova). Mesmo `CIRCUIT_BREAKER_THRESHOLD = 5` do WhatsApp. Inserção no loop de `send-email/index.ts`: incrementa no `catch` de cada falha real de envio, zera a cada sucesso, e ao atingir o threshold pausa (`pause_reason='error'`), notifica, loga o evento, e sai do loop sem continuar pro fluxo normal de reagendamento (senão o `scheduleNextBatch` re-invocaria a função imediatamente contra uma conta já quebrada). `resume_campaign()` já é genérico o suficiente pra `pause_reason='error'` em qualquer canal — sem mudança de RPC necessária.

Sentinela de engajamento (zero-replies) não entra nesta rodada pro e-mail — a métrica análoga seria zero-*opens*, mas pixels de rastreio são bloqueados por muitos provedores hoje, tornando esse sinal pouco confiável; deixar como projeto futuro separado.

### Frontend

- **`CampaignTimeline`** (novo `src/components/campaigns/CampaignTimeline.tsx`): lista paginada de `campaign_events` (RLS já filtra por org, sem RPC necessária pra leitura), ícone/tom reusando o sistema de `recipientErrorMeta.tsx` (extrair um `campaignEventMeta.tsx` irmão, mesma estrutura). Posição: logo abaixo do bloco de timeline de sequência existente (`CampaignDetail.tsx` ~1198-1328) — mesmo padrão visual de linha do tempo, agora genérico pra qualquer campanha. Colapsada além de ~10 eventos por padrão.

### Tempo real (acompanhar disparos em tempo real)

Ambas as telas já usam Supabase Realtime (`postgres_changes`) hoje — confirmado no código:
- `CampaignDetail.tsx:219-284` já assina `UPDATE` em `campaigns`/`campaign_steps`, `UPDATE`+`INSERT` em `campaign_recipients`, tudo filtrado por `campaign_id=eq.${id}`.
- `Campaigns.tsx:311-336` já assina `UPDATE`+`INSERT` em `campaigns` filtrado por `org_id=eq.${org.id}`, e o merge no cache é um spread (`{ ...c, ...updated }`, linha 323) — não uma lista fixa de campos. Isso significa que o badge de saúde do Comparativo (cor por `pause_reason`, dado de `consecutive_failures`) **já vai atualizar em tempo real automaticamente**, desde que esses campos estejam no `select()` da query inicial — sem precisar de nenhuma assinatura nova nessa tela.

O que falta de verdade pra "acompanhar os disparos em tempo real" é a tabela nova: `campaign_events` não existe ainda, então nenhuma assinatura cobre ela. A Fase 4 (frontend) precisa adicionar ao `CampaignTimeline`, no mesmo `useEffect`/canal já existente em `CampaignDetail.tsx` (não um canal novo — um `.on()` extra no canal que já é aberto e limpo ali):

```typescript
.on('postgres_changes', {
  event: 'INSERT',
  schema: 'public',
  table: 'campaign_events',
  filter: `campaign_id=eq.${id}`,
}, (payload) => {
  qc.setQueryData<CampaignEvent[]>(['campaign-events', id], (old) =>
    old ? [payload.new as CampaignEvent, ...old] : old
  )
})
```

Isso faz cada `batch_sent`/`step_started`/pausa aparecer na timeline no instante em que o backend insere a linha — sem polling, mesmo padrão já usado pra `campaign_recipients`. Nenhuma mudança adicional é necessária em `Campaigns.tsx` (o badge já é cobrido pela assinatura existente); a tela principal (lista "Todas as campanhas") não ganha timeline própria — só o Comparativo tem o badge, por design (ver "Explicitamente fora deste projeto").
- **3 gráficos** (novo `src/components/charts/LazyCampaignCharts.tsx`, lazy-loaded, separado do `LazyCharts.tsx` do Dashboard):
  1. Enviados/falhas ao longo do tempo (área ou barra empilhada, reconstruído dos eventos `batch_sent`) — o de maior valor, serve tempo-real (`refetchInterval` enquanto `status='enviando'`) e histórico.
  2. Funil sent→delivered→opened→clicked (só e-mail, `BarChart` horizontal — recharts não tem funil nativo, reusa colunas já existentes em `campaigns`, sem query nova).
  3. Falhas por tipo de erro (barra horizontal, cores de `TONE_CLASSES`), alimentado pela nova RPC — versão expandida do banner de texto que já existe (manter o banner pros 1-2 tipos dominantes, o gráfico é o "ver detalhes").
- **Filtro por tipo de erro** na lista de destinatários: um select secundário (só aparece com a aba "Falhou" ativa), populado por `failedKindsSorted` (já computado hoje), sem reestruturar as 4 abas de status existentes.
- **`Campaigns.tsx`**: só a view "Comparativo" ganha um badge de saúde por linha (cor por `pause_reason`, dado já carregado, sem query nova) — a lista principal não muda (evita N+1).

## Fases de execução (planos separados, ordem sequencial)

Mesmo padrão do projeto anti-ban: cada fase é um plano próprio via `writing-plans`, executado com `subagent-driven-development` antes de avançar pra próxima.

1. **Infraestrutura do log de eventos** — migration `campaign_events` (schema+RLS+índices) + `_shared/campaign-events.ts` + RPC `campaign_error_breakdown`. Tudo mais depende disso existir primeiro.
2. **Paridade de circuit breaker no e-mail** — mudança de comportamento real e isolada (campanhas de e-mail passam a poder auto-pausar); feita e verificada separada da parte de logging (puramente aditiva) para poder isolar/reverter se algo se comportar de forma inesperada.
3. **Instrumentação dos 4 backends** — `send-whatsapp`, `send-email` (já com o circuit breaker da fase 2), `advance-sequence`, `auto-resume-campaigns`/watchdog — uma linha de log ao lado de cada `notifications.insert`/transição de estado já existente.
4. **Frontend** — `CampaignTimeline` (com assinatura Realtime `INSERT` em `campaign_events`, ver seção "Tempo real"), 3 gráficos, filtro por erro, badge no Comparativo (já cai de graça na assinatura Realtime existente de `Campaigns.tsx`, `select('*')` na linha 90 já traz `pause_reason`/`consecutive_failures`). Feito por último de propósito, contra eventos reais já sendo gerados pelas fases 1-3, evitando retrabalho por suposições erradas sobre volume/formato dos dados.

## Segurança

- `campaign_events` tem RLS por `org_id = my_org_id()` na leitura, sem policy de escrita (só `service_role`/RPCs `SECURITY DEFINER`) — mesma postura de `campaign_recipients`/`campaigns`.
- `campaign_error_breakdown` RPC reforça org-scoping via join explícito (`SECURITY DEFINER` ignora RLS, então o `WHERE c.org_id = my_org_id()` é a única barreira) — mesmo padrão de defesa-em-profundidade já usado em `campaign_stats()`.
- Nenhum dado novo sensível é introduzido — eventos referenciam apenas `campaign_id`/`step_id`/contadores, sem PII de lead nas mensagens de evento.

## Testes

- Testes de unidade Deno pro helper `logCampaignEvent`/`logBatchSent` (best-effort, nunca lança).
- `deno check`/`tsc --noEmit`/`npm run build` limpos em cada fase.
- Teste funcional real (Playwright): criar/rodar uma campanha de teste de cada tipo (email simples, WhatsApp simples, WhatsApp multi-instância, sequência) e confirmar que eventos aparecem na timeline, gráficos renderizam com dados reais, filtro de erro funciona, e o circuit breaker do e-mail realmente pausa após falhas consecutivas simuladas.
- Não disparar campanha real para leads reais — mesma fronteira desta sessão inteira; usar contas/campanhas de teste.

## Deploy

Mesmo fluxo já estabelecido: migrations + Edge Functions via SSH manual (self-hosted, sem CLI/pipeline); frontend via git push + "Implantar" no Easypanel.

## Riscos

- `send-whatsapp/index.ts` e `send-email/index.ts` são os arquivos mais críticos do produto — a fase 2 (circuit breaker de e-mail) é uma mudança de comportamento real, não só aditiva, e merece review dedicado (nível opus) antes de seguir pra instrumentação.
- Volume de `campaign_events`: `batch_sent` pode gerar muitas linhas em campanhas grandes/lentas — os índices propostos cobrem o padrão de leitura (por campanha, mais recente primeiro), mas vale monitorar crescimento da tabela depois de em produção por um tempo.

## Explicitamente fora deste projeto

- Sentinela de engajamento (zero-opens) pro e-mail — sinal pouco confiável (pixels bloqueados), fica pra um ciclo futuro dedicado.
- Gráfico de breakdown por instância (multi-instância) — a tabela já existente serve bem esse caso, não vale um 4º gráfico nesta rodada.
- Qualquer mudança na lista principal de `Campaigns.tsx` além do badge no Comparativo — evita N+1 de queries numa tela de navegação.
