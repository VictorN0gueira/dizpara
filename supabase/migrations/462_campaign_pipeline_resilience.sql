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
