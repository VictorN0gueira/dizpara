# Resiliência Multi-Tenant do Pipeline de Campanhas — Design

## Contexto

Segunda frente do pedido original do usuário nesta sessão: "o mesmo vale para campanhas, elas não travarem, não engasgarem e não darem erros, já que somos um SaaS e vamos ter vários users ao mesmo tempo." A primeira frente (busca de leads/Radar) foi fechada, deployada e verificada ao vivo em 2026-09-02 (fila/trabalhador pra chamadas ao Google, ver `docs/superpowers/specs/2026-09-02-google-api-queue-design.md`).

Esta frente cobre o pipeline de disparo de campanhas (WhatsApp via Evolution API). Exploração de código real (não hipotética) achou 3 problemas concretos:

1. **`processScheduledTriggers` (trigger-processor) pode disparar o mesmo gatilho agendado duas vezes.** Hoje ele lê os gatilhos elegíveis, executa as ações pra cada lead, e só marca `last_fired`/`last_run_at` no FINAL do processamento — sem nenhuma trava. Se um tick do cron (a cada minuto) demorar mais de 60 segundos — plausível, já que processa até 50 gatilhos × 100 leads cada, com chamadas reais de WhatsApp/e-mail/IA por lead —, o próximo tick pode ler o MESMO gatilho ainda não marcado como disparado e executá-lo de novo pros mesmos leads. Mensagem duplicada, ação de IA cobrada 2x.

2. **Sem justiça entre orgs na captura de lote.** `claim_pending_flow_runs` (flow-processor, migration 391) captura até 50 execuções de fluxo pendentes de QUALQUER org, sem nenhum critério de distribuição — uma org com muito volume pendente pode ocupar o lote inteiro de um tick, atrasando outras orgs que também têm trabalho pendente naquele mesmo minuto. O mesmo padrão existe em `auto-resume-campaigns` (gatilho `next_batch`): a consulta de campanhas devidas pra próximo lote não tem `ORDER BY` nem separação por org — se várias campanhas de uma mesma org vencerem no mesmo minuto, elas podem preencher todas as 20 vagas do tick, atrasando campanhas de outras orgs.

3. **Zero visibilidade de carga do sistema.** Nenhuma das filas de campanha (fluxos, disparo) tem um alerta de backlog — diferente do Radar, que já avisa via Sentry quando a fila de monitores atrasados cresce demais.

**Preocupação levantada e resolvida durante o brainstorming**: campanhas em aquecimento de chip (ou pacing deliberado ao longo de dias) NÃO seguram o sistema por horas — confirmado no código (`send-whatsapp/index.ts`, todos os níveis de velocidade usam `batchSize: 1`): uma campanha em qualquer velocidade de aquecimento manda 1 mensagem, define `next_batch_at`/`resume_at` no futuro (3 a 30 minutos, dependendo da velocidade), e sai completamente da disputa até esse horário chegar. O mecanismo de justiça abaixo só precisa resolver o caso de várias orgs vencendo no MESMO tick — não o caso de uma campanha "segurar" um recurso por dias.

## Design

### 1. Captura atômica pra gatilhos agendados (corrige o achado #1)

Nova coluna `triggers.scheduled_claimed_at timestamptz` (nullable). Nova função SQL `claim_scheduled_triggers(p_limit int default 50)`:

- Filtra os mesmos critérios de hoje (`event_type='scheduled'`, `enabled=true`, `paused_by_admin=false`) MAIS `(scheduled_claimed_at IS NULL OR scheduled_claimed_at < now() - INTERVAL '5 minutes')`.
- Captura via `FOR UPDATE SKIP LOCKED` (mesmo padrão de `claim_pending_flow_runs`, migration 391), marcando `scheduled_claimed_at = now()` atomicamente.
- Retorna os gatilhos capturados — a lógica de decidir se cada um está de fato "devido agora" (comparar `conditions.run_at`/`repeat`/`last_fired`) continua em TypeScript, sem mudança nenhuma. Um gatilho capturado mas ainda não devido (ex: `run_at` no futuro) simplesmente não executa nada nesse ciclo — ele fica "reservado" por até 5 minutos, o que não atrapalha gatilhos com repetição diária/semanal (a janela de 5 min é irrelevante comparada à granularidade de horas/dias desses agendamentos).
- 5 minutos de expiração: bem acima do tempo real de processamento de um gatilho (mesmo no pior caso, 100 leads com ações), então um `scheduled_claimed_at` "travado" só acontece se a invocação anterior realmente morreu no meio do processamento — nesse caso, o reclaim depois de 5 min garante que o gatilho não fica esquecido pra sempre (mesmo padrão de reclaim já usado em ~10 filas diferentes deste projeto).

`processScheduledTriggers` passa a chamar `claim_scheduled_triggers` no lugar do `select` direto de hoje — o resto da função (avaliação de `run_at`/`repeat`, execução das ações, update final de `last_fired`) não muda.

### 2. Justiça entre orgs — round-robin, não teto fixo (corrige o achado #2)

**Por que não um teto fixo por org**: um número fixo (ex: "máximo 10 por org por lote") tem dois problemas reais — desperdiça capacidade quando só uma org tem trabalho pendente (ela fica limitada mesmo sem ninguém competindo pelo recurso), e pode zerar orgs menores quando muitas orgs competem ao mesmo tempo (as primeiras N orgs, na ordem que a consulta retornar, levam o lote inteiro antes das últimas serem sequer consideradas).

**Design escolhido — round-robin por "posição na fila da própria org"**: calcula, pra cada linha elegível, sua posição relativa DENTRO da fila da própria org (a mais antiga pendente daquela org é posição 1, a segunda mais antiga é posição 2, etc. — via `row_number() over (partition by org_id order by <campo de tempo>)`). Ao montar o lote, prioriza estritamente por essa posição: a posição 1 de TODAS as orgs entra antes da posição 2 de QUALQUER org.

Resultado prático:
- Só 1 org com trabalho pendente → ela recebe o lote inteiro (nenhuma capacidade desperdiçada).
- N orgs disputando o mesmo tick → o lote se divide proporcionalmente entre elas (a mais antiga de cada uma primeiro), sem nenhuma zerar as outras.
- Nenhuma org espera "pra sempre" — na pior hipótese de disputa pesada, ela ainda entra numa fatia proporcional do lote atual, e o cron roda de novo no minuto seguinte.

Aplicado em dois lugares:
- `claim_pending_flow_runs` (migration 391) — reescrita pra rankear por `(org_id, resume_at)` antes de aplicar `FOR UPDATE SKIP LOCKED` na captura real.
- Nova função SQL `get_due_campaign_batches_fair(p_limit int default 20)` pra substituir a consulta direta de `auto-resume-campaigns` (gatilho `next_batch`) — mesmo princípio de ranking por `(org_id, next_batch_at)`.

Nenhuma mudança na arquitetura de claim/lock já existente — só a ORDEM em que as linhas elegíveis são escolhidas pra entrar no lote.

### 3. Alerta de backlog (corrige o achado #3)

Reaproveita o padrão já existente do Radar (alerta via Sentry quando a fila de monitores atrasados ultrapassa um limite). Dois alertas novos, no mesmo estilo:

- `flow_automation_runs` com `status='pending' AND resume_at <= now()` acima de um limiar (ex: 200 linhas) — sinal de que o processamento está ficando pra trás do volume real.
- Campanhas com `next_batch_at` vencido há mais de N minutos sem terem sido pegas — sinal equivalente pro pipeline de disparo.

Implementado como uma checagem leve dentro das próprias funções já agendadas (`flow-processor` no modo `resume_pending`, `auto-resume-campaigns` no gatilho `next_batch`) — sem cron novo, sem tabela nova, só uma consulta de contagem + log de alerta quando o limiar é ultrapassado, igual ao padrão do Radar.

## Testes

- Teste SQL de `claim_scheduled_triggers` sob concorrência (duas capturas simultâneas nunca pegam o mesmo gatilho) — verificação manual via psql, mesmo estilo já usado nas migrations desta sessão (sem framework de teste SQL automatizado neste projeto).
- Teste SQL de `claim_pending_flow_runs`/`get_due_campaign_batches_fair` com um cenário sintético (múltiplas orgs com quantidades diferentes de trabalho pendente) confirmando a distribuição round-robin esperada.
- Regressão: suíte Deno completa de `trigger-processor`, `flow-processor` continua passando.
- Verificação ao vivo em produção: forçar um cenário de múltiplos gatilhos/fluxos pendentes de orgs de teste e confirmar a distribuição correta, seguindo o mesmo padrão de verificação ao vivo usado na Fase 1 de leads.

## Fora de escopo

- Painel de observabilidade novo no admin — o alerta reaproveita o padrão de log/Sentry já existente, sem UI nova.
- Qualquer mudança em `send-whatsapp`/`whatsapp-send-guard` (antiban por instância) — já funciona corretamente e não foi identificado nenhum achado ali.
- Priorização por plano (Básico/Starter/Pro/Business) na ordem dos lotes — não foi pedido nesta frente; o round-robin trata todas as orgs igualmente, independente de plano.
