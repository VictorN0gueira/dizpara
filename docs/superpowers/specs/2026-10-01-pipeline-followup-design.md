# Follow-up configurável por estágio do pipeline — Design

**Plano 3 de 3** do pedido original de evolução do pipeline de leads (Plano 1, colunas de pipeline dinâmicas, e Plano 2, IA qualificadora por tools, ambos já concluídos e deployados em 2026-10-01).

## Contexto

Hoje, mover um lead pra um estágio pode disparar uma automação IMEDIATA (evento `lead_status_changed`, já existente desde a migration 060, com ações `send_whatsapp`/`send_email` já suportadas pelo motor clássico de automações). O que **não existe** é um lembrete de inatividade generalizado: "o lead ficou parado neste estágio por N tempo, sem o lead responder e sem um humano mexer — manda um follow-up automático". O único precedente são os crons de auto-descarte (`089`/`096`), que fazem exatamente esse tipo de varredura por tempo parado, mas só pra `em_contato` e só pra **descartar**, nunca pra enviar mensagem, e não são generalizados por estágio.

## Decisões de escopo (confirmadas com o usuário nesta sessão)

1. **Cada regra escolhe o gatilho**: `immediate` (dispara na hora que o lead entra no estágio, reusando o evento `lead_status_changed` que já existe) OU `inactivity` (dispara depois de N horas/dias sem o lead responder e sem mudar de estágio).
2. **Recorrência com teto, só pro caso `inactivity`**: se o lead continuar sem responder, repete a cada `repeat_interval_hours` até `max_attempts`. O caso `immediate` é sempre um tiro único por entrada no estágio (não tem "recorrência" — é reativo a um evento que só acontece uma vez por entrada).
3. **Um canal por regra** (e-mail OU uma conexão WhatsApp específica, oficial ou não-oficial). Pra cobrir dois canais no mesmo estágio, o usuário cria duas regras.
4. **Novo limite de plano com DUAS dimensões**: quantidade de regras `is_active` ao mesmo tempo (trigger de banco, convenção do projeto) E teto de volume de envios reais por mês (enforçado no momento do envio, não na criação da regra) — a recorrência faz uma única regra mal configurada gerar centenas de envios reais, por isso as duas travas.
5. **Escopo de estágios**: qualquer estágio ativo (de sistema ou customizado) **exceto** `descartado` e `vendido` — os dois são terminais, não faz sentido "lembrar" um lead já descartado ou já vendido.
6. **Cancelamento automático**: o lead mudar de estágio OU responder (nova mensagem inbound) cancela qualquer follow-up pendente daquele lead naquele estágio. Mudança de estágio é verificada reativamente (mesmo gatilho de `lead_status_changed`); resposta do lead é revalidada **no momento do envio** pelo cron, não por um gatilho reativo separado (mesmo padrão que os crons de auto-descarte já usam hoje — mais barato que manter um 2º caminho reativo).

## Arquitetura

### Dados

```sql
-- 1 linha por regra configurada pelo usuário.
CREATE TABLE public.pipeline_followup_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  status text NOT NULL, -- slug do estágio (sistema ou customizado) -- igual ai_pipeline_stage_rules, NÃO é FK física
  trigger_type text NOT NULL CHECK (trigger_type IN ('immediate', 'inactivity')),
  delay_hours integer, -- NULL se immediate; obrigatório (>0) se inactivity
  repeat_interval_hours integer, -- só usado se inactivity; NULL = não repete (1 tiro só)
  max_attempts integer NOT NULL DEFAULT 1, -- só relevante se inactivity
  channel_type text NOT NULL CHECK (channel_type IN ('email', 'whatsapp')),
  email_config_id uuid REFERENCES email_configs(id), -- obrigatório se channel_type='email'
  instance_id uuid REFERENCES whatsapp_instances(id), -- obrigatório se channel_type='whatsapp'
  message_body text NOT NULL, -- com variáveis {nome}/{cidade}/etc, mesmo padrão de interpolateVars
  whatsapp_template_id uuid, -- obrigatório se instance_id aponta pra uma conexão provider='meta_official' (template Meta)
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 1 linha por (lead, regra) com follow-up pendente/já processado.
CREATE TABLE public.pipeline_followup_schedule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  rule_id uuid NOT NULL REFERENCES pipeline_followup_rules(id) ON DELETE CASCADE,
  scheduled_for timestamptz NOT NULL,
  attempts_sent integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'cancelled', 'exhausted')),
  last_sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
```

### Caminho `immediate`

Handler novo no `trigger-processor` (reage ao mesmo evento `lead_status_changed` que já cascata pra lá desde a migration 060): ao receber o evento, verifica se existe `pipeline_followup_rules` ativa com `trigger_type='immediate'` pro `new_status`. Se sim, manda a mensagem **na hora**, reusando os mesmos helpers de envio que `actionSendWhatsApp`/`actionSendEmail` já usam — nunca reimplementando lógica de envio, guard de janela/template Meta, ou `checkWhatsAppSendGuard`. Mesmo sendo síncrono (sem período `pending`), insere uma linha em `pipeline_followup_schedule` já com `status='sent'`/`last_sent_at=now()` — **não é agendamento, é registro de auditoria** — pra que o teto de volume/mês (abaixo) conte os dois caminhos (`immediate` e `inactivity`) a partir da mesma tabela, sem precisar de um contador paralelo.

### Caminho `inactivity`

Mesmo handler de `lead_status_changed`: se existe regra ativa `trigger_type='inactivity'` pro `new_status`, insere uma linha em `pipeline_followup_schedule` com `scheduled_for = now() + delay_hours`.

Cron novo (mesmo molde de `089_auto_discard_inactive_email_leads.sql`/`096_auto_discard_inactive_whatsapp_leads.sql`, generalizado): roda periodicamente, pega linhas `status='pending'` com `scheduled_for <= now()`, e pra cada uma:
1. Revalida: o lead ainda está no MESMO estágio que gerou o agendamento? Não chegou nenhuma mensagem inbound desde a entrada (ou desde o último envio)? Se qualquer uma falhar, marca `cancelled` e segue.
2. Checa o teto de volume/mês da org — se estourado, pula o envio (não marca `cancelled`, deixa `pending` pra tentar de novo na próxima rodada do cron, dentro da mesma janela de `scheduled_for` já vencida).
3. Envia (mesmos guardrails do caminho `immediate`).
4. Se `attempts_sent + 1 < max_attempts` e `repeat_interval_hours` não é nulo: incrementa `attempts_sent`, reagenda `scheduled_for = now() + repeat_interval_hours`. Senão marca `exhausted`.

### Cancelamento

O mesmo gatilho de banco de `lead_status_changed` (migration 060) ganha uma ação adicional: ao detectar mudança de estágio, marca `cancelled` qualquer linha `pending` de `pipeline_followup_schedule` daquele lead cujo `rule_id` aponte pro estágio ANTIGO (o estágio que o lead está deixando). Atômico via `UPDATE ... WHERE status='pending'` (mesmo padrão de corrida já resolvido no Plano 1 pros triggers de limite).

### Limite de plano

**Regras ativas**: trigger de banco `BEFORE INSERT OR UPDATE OF is_active ON pipeline_followup_rules`, contando linhas `is_active=true` da org contra `plan_resource_limit()` (nova chave, ex. `pipeline_followup_rules`) — mesmo padrão dos outros limites do projeto, nunca só frontend.

**Volume/mês**: `COUNT(*) FROM pipeline_followup_schedule WHERE org_id=X AND status='sent' AND last_sent_at >= início_do_mês_corrente` — mesma tabela conta os dois caminhos (ver nota de auditoria do caminho `immediate` acima). Checado tanto no handler síncrono do evento (`immediate`) quanto no passo 2 do cron (`inactivity`) — nunca bloqueia a criação/ativação da regra, só pula o envio se o teto já foi atingido naquele mês, registrando isso de forma visível (log + talvez uma notificação se for a primeira vez que a org bate no teto).

## Fora de escopo (decidido explicitamente)

- Múltiplos canais numa única regra (fan-out) — uma regra = um canal; duas regras pro mesmo estágio cobre o caso de querer os dois.
- Follow-up em `descartado`/`vendido` — terminais, de propósito fora.
- Editor visual de fluxo pra esta feature — é uma UI dedicada e simples na própria coluna do Kanban, não o editor de Fluxos PLUS (ver "Abordagem B" descartada na sessão de brainstorm).
- Cancelamento reativo a resposta do lead (gatilho síncrono no momento que a mensagem chega) — revalidado no momento do envio pelo cron, mesmo padrão dos crons de auto-descarte já em produção.

## Testes

- **Unitários**: cálculo de próxima tentativa (reagendar vs. `exhausted` ao bater `max_attempts`); decisão `immediate` vs. `inactivity` ao processar o evento de entrada no estágio; revalidação "ainda no estágio + sem resposta nova" isolada da lógica de envio; checagem do teto de volume/mês.
- **Integração**: gatilho de `lead_status_changed` cancelando agendamento pendente ao mudar de estágio; RPC de criação/ativação de regra bloqueando acima do limite de regras ativas; cron processando um lote misto (vencidos, não-vencidos, cancelados) e só agindo nos certos.
- **Verificação ao vivo** (org "DizPara Admin"): regra `immediate` — mover um lead pro estágio e confirmar envio real; regra `inactivity` com delay curto (minutos, só pro teste) — confirmar que o cron manda depois do prazo e não antes; responder antes do prazo vencer e confirmar que o cron NÃO manda; mover o lead de estágio antes do prazo e confirmar o mesmo.
