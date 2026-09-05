-- Migration 489 — achado pendente da Fase 5 (Conexões) da mega-auditoria
-- "de cabo a rabo": whatsapp-webhook fazia um SELECT de verificação de
-- duplicata (dedup por external_id) e só gravava o INSERT "de verdade" bem
-- mais adiante no fluxo, depois de efeitos colaterais caros (transcrição de
-- áudio via Whisper, incremento de score, insert de campaign_button_events).
-- Uma retentativa GENUÍNA da Evolution API (timeout do lado dela, comum em
-- webhooks) chegando quase ao mesmo tempo passava pelo MESMO SELECT duas
-- vezes (nenhuma das duas tinha gravado ainda) e rodava os efeitos caros em
-- dobro — mesmo com o disparo de automação em si já protegido por um índice
-- único em (org_id, external_id) de whatsapp_messages.
--
-- Fix: uma trava atômica dedicada, reivindicada ANTES de qualquer efeito
-- colateral (via INSERT que falha em unique_violation pra quem perder a
-- corrida) — tabela própria em vez de usar whatsapp_messages diretamente
-- porque o INSERT completo daquela tabela depende de dados só conhecidos
-- DEPOIS dos efeitos colaterais (corpo transcrito, direção, etc.); a trava
-- só precisa saber "alguém já está processando este external_id".
create table public.whatsapp_webhook_dedup (
  org_id      uuid not null,
  external_id text not null,
  claimed_at  timestamptz not null default now(),
  primary key (org_id, external_id)
);

alter table public.whatsapp_webhook_dedup enable row level security;
revoke all on public.whatsapp_webhook_dedup from anon, authenticated, public;
grant all on public.whatsapp_webhook_dedup to service_role;

-- Retenção curta — webhooks da Evolution não retentam além de minutos/horas
-- (não dias), 3 dias já é generoso. Mesmo padrão de cron de limpeza direto
-- (sem função dedicada) já usado em dizpara-lead-reservations-cleanup
-- (migration 469).
select cron.schedule(
  'dizpara-cleanup-wa-webhook-dedup',
  '0 4 * * *',
  $$ delete from public.whatsapp_webhook_dedup where claimed_at < now() - interval '3 days'; $$
);
