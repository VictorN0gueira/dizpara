-- 591: e-mail de BLOQUEIO por falta de pagamento + aposentar o aviso "suspensa amanha".
-- Regra do dono (2026-10-04): cada tentativa de cobranca que falha manda um e-mail
-- personalizado (stripe-webhook, template payment_failed por tentativa); se a conta
-- continuar sem pagar, o ULTIMO e-mail informa que a conta foi bloqueada ate o pagamento.
--
-- Hoje o bloqueio acontece no instante em que grace_period_end passa (check_subscription_active
-- devolve 'payment_overdue'; o front redireciona pra /billing). Nao existe e-mail nesse
-- instante: so o aviso de 24 h antes (cron grace-period-warnings, migration 032) e o de
-- suspensao total 14 dias depois (migration 253). O de 24 h e aposentado aqui: o e-mail da
-- ULTIMA tentativa ja traz a data e a hora do bloqueio (evita 5 e-mails em 3 dias).
--
-- Secrets via Vault (mesmos de 032/588: transactional_url, internal_function_token).

-- ============================================================
-- 1. Coluna + reset
-- ============================================================
alter table public.subscriptions
  add column if not exists payment_blocked_email_sent_at timestamptz;

-- A flag volta a null quando a carencia muda (admin estendeu, nova falha de pagamento) ou quando
-- a assinatura volta a 'active' (pagou): o proximo bloqueio avisa de novo. Mesmo padrao do
-- trg_reset_grace_warning (032). So em mudanca REAL (is distinct from): o webhook regrava os
-- mesmos valores em varios eventos.
create or replace function public.reset_payment_blocked_email_on_change()
returns trigger language plpgsql as $$
begin
  if new.grace_period_end is distinct from old.grace_period_end
     or (new.status = 'active' and old.status is distinct from 'active') then
    new.payment_blocked_email_sent_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_reset_payment_blocked_email on public.subscriptions;
create trigger trg_reset_payment_blocked_email
  before update of grace_period_end, status on public.subscriptions
  for each row execute function public.reset_payment_blocked_email_on_change();

-- ============================================================
-- 2. Funcao do cron
-- ============================================================
-- Seleciona quem esta bloqueado agora: past_due com a carencia VENCIDA, assinatura Stripe
-- real, org ainda nao suspensa (a suspensao total tem e-mail proprio) e que ja foi AVISADA de
-- falha de pagamento nos ultimos 30 dias (payment_failed ou payment_action_required). Sem esse
-- ultimo filtro, um bloqueio por disputa/chargeback (stripe-webhook zera a carencia de
-- proposito) mandaria "o prazo para regularizar terminou" a quem nunca foi avisado de nada.
create or replace function public.trigger_payment_blocked_notices()
returns table(org_id uuid, sent boolean)
language plpgsql
security definer
set search_path = public, extensions, vault
as $$
declare
  v_sub            record;
  v_url            text;
  v_internal_token text;
  v_request_id     bigint;
begin
  select decrypted_secret into v_url
  from vault.decrypted_secrets where name = 'transactional_url' limit 1;
  select decrypted_secret into v_internal_token
  from vault.decrypted_secrets where name = 'internal_function_token' limit 1;

  if v_url is null or v_internal_token is null or length(v_url) = 0 or length(v_internal_token) = 0 then
    raise exception 'Vault secret "transactional_url" ou "internal_function_token" ausente. Crie via vault.create_secret(...)';
  end if;

  for v_sub in
    select s.org_id, s.plan, s.grace_period_end
    from public.subscriptions s
    join public.organizations o on o.id = s.org_id
    where s.status = 'past_due'
      and s.stripe_subscription_id is not null
      and s.stripe_subscription_id not like 'admin\_%'
      and s.grace_period_end is not null
      and s.grace_period_end <= now()
      and s.payment_blocked_email_sent_at is null
      and o.suspended_at is null
      and exists (
        select 1 from public.transactional_send_log l
        where l.org_id = s.org_id
          and l.send_type in ('payment_failed', 'payment_action_required')
          and l.status = 'sent'
          and l.created_at > now() - interval '30 days'
      )
    -- Duas execucoes simultaneas nao pegam a mesma linha (SKIP LOCKED); NO KEY UPDATE nao
    -- conflita com o KEY SHARE das FKs (CLAUDE.md).
    for no key update of s skip locked
  loop
    -- pg_net e assincrono: http_post devolve o id da request enfileirada. Marca como enviado
    -- so se enfileirou (mesmo criterio de 032/588).
    select net.http_post(
      url := v_url,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'X-Internal-Token', v_internal_token
      ),
      body := jsonb_build_object(
        'type', 'payment_blocked',
        'org_id', v_sub.org_id,
        'plan', v_sub.plan
      ),
      timeout_milliseconds := 15000
    ) into v_request_id;

    -- A marcacao confere a carencia que originou o envio: se um admin estendeu a carencia (ou
    -- o cliente pagou) entre o SELECT e este UPDATE, a flag NAO e gravada.
    if v_request_id is not null then
      update public.subscriptions
        set payment_blocked_email_sent_at = now()
        where subscriptions.org_id = v_sub.org_id
          and subscriptions.grace_period_end = v_sub.grace_period_end
          and subscriptions.payment_blocked_email_sent_at is null;
    end if;

    org_id := v_sub.org_id;
    sent := v_request_id is not null;
    return next;
  end loop;

  return;
end;
$$;

-- Nomear as TRES roles: REVOKE so de PUBLIC e no-op neste projeto (default privileges do
-- schema public dao EXECUTE direto a anon/authenticated).
revoke all on function public.trigger_payment_blocked_notices() from public, anon, authenticated;
grant execute on function public.trigger_payment_blocked_notices() to service_role;

revoke all on function public.reset_payment_blocked_email_on_change() from public, anon, authenticated;

-- ============================================================
-- 3. Cron: aposenta grace-period-warnings e cria payment-blocked-notices
-- ============================================================
-- Por jobid (cron.unschedule('nome') e no-op quando chamado fora do role dono do job). A
-- migration FALHA se sobrar algo diferente de: 0 jobs grace-period-warnings e exatamente 1
-- payment-blocked-notices (uma duplicata mandaria o e-mail duas vezes).
do $cron_setup$
declare
  v_jobid bigint;
  v_old int;
  v_new int;
begin
  for v_jobid in select jobid from cron.job where jobname in ('grace-period-warnings', 'payment-blocked-notices') loop
    perform cron.unschedule(v_jobid);
  end loop;

  perform cron.schedule(
    'payment-blocked-notices',
    '*/10 * * * *',
    'select public.trigger_payment_blocked_notices();'
  );

  select count(*) into v_old from cron.job where jobname = 'grace-period-warnings';
  select count(*) into v_new from cron.job where jobname = 'payment-blocked-notices';
  if v_old <> 0 or v_new <> 1 then
    raise exception 'cron inconsistente: grace-period-warnings=% (esperado 0), payment-blocked-notices=% (esperado 1)', v_old, v_new;
  end if;
end;
$cron_setup$;

-- trigger_grace_warnings() (032) continua existindo no banco, sem agendamento: reverter e so
-- recriar o job. Nao ha mais nada que chame essa funcao.
