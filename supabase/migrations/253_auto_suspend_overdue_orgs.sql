-- Migration 253 — Auto-suspensão por inadimplência prolongada + auto-reativação
--
-- Problema: hoje suspender/reativar uma org por falta de pagamento é 100%
-- manual (o operador precisa lembrar de checar orgs "overdue" há muito tempo
-- e suspender via painel admin, e depois lembrar de reativar quando o cliente
-- paga). O fluxo de grace period (3 dias, migration 032/106) já bloqueia o
-- acesso via "overdue", mas não marca a org como suspended_at.
--
-- Esta migration adiciona:
-- 1. auto_suspend_overdue_orgs() — cron horário. Suspende orgs com
--    subscriptions.status='past_due' cujo grace_period_end expirou há mais
--    de 14 dias. Usa suspended_by = NULL como marcador de "suspensão
--    automática" (nunca confundir com suspensão manual de admin, que sempre
--    tem suspended_by = <uuid do admin>).
-- 2. auto_unsuspend_on_payment_recovered() — trigger AFTER UPDATE em
--    subscriptions. Quando status muda para 'active', reativa a org SE E
--    SOMENTE SE ela estava suspensa com suspended_by IS NULL (suspensão
--    automática). Nunca reativa suspensão manual (ex.: abuso) — mesmo que a
--    assinatura Stripe volte a ficar ativa.
--
-- Ambas reusam o padrão de envio de email via pg_net + vault secrets
-- ('transactional_url', 'internal_function_token') já estabelecido em
-- trigger_grace_warnings (migration 032).

-- ============================================================
-- 1. Auto-suspensão — cron horário
-- ============================================================
create or replace function public.auto_suspend_overdue_orgs()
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
  v_payload        jsonb;
  v_has_admin      boolean;
  v_secrets_ok     boolean;
  v_reason         text := 'Suspensa automaticamente por inadimplência (mais de 14 dias sem pagamento desde o fim do período de tolerância)';
begin
  select decrypted_secret into v_url
  from vault.decrypted_secrets where name = 'transactional_url' limit 1;
  select decrypted_secret into v_internal_token
  from vault.decrypted_secrets where name = 'internal_function_token' limit 1;

  v_secrets_ok := (v_url is not null and v_internal_token is not null and length(v_url) > 0 and length(v_internal_token) > 0);

  if not v_secrets_ok then
    -- Nao aborta o cron: suspender orgs inadimplentes eh a acao de negocio
    -- principal e nao pode ficar bloqueada por uma dependencia de notificacao.
    -- Loud em log via WARNING, mas o loop abaixo segue suspendendo normalmente.
    raise warning 'Vault secret "transactional_url" ou "internal_function_token" ausente. Crie via vault.create_secret(...)';
  end if;

  for v_sub in
    select s.org_id
    from public.subscriptions s
    join public.organizations o on o.id = s.org_id
    where s.status = 'past_due'
      and s.stripe_subscription_id is not null
      and s.grace_period_end is not null
      and s.grace_period_end <= now() - interval '14 days'
      and o.suspended_at is null
  loop
    -- Anti-lateral-movement: nunca suspende org com platform admin dentro
    -- (mesma regra do suspendOrg() manual em admin-actions/index.ts) — senão
    -- o cron poderia trancar o próprio admin fora do painel.
    select exists (
      select 1 from public.profiles p
      join public.platform_admins pa on pa.user_id = p.id
      where p.org_id = v_sub.org_id
    ) into v_has_admin;

    if v_has_admin then
      continue;
    end if;

    update public.organizations
    set suspended_at = now(),
        suspended_reason = v_reason,
        suspended_by = null
    where id = v_sub.org_id;

    if v_secrets_ok then
      v_payload := jsonb_build_object(
        'type', 'account_suspended',
        'org_id', v_sub.org_id,
        'reason', v_reason
      );

      select net.http_post(
        url := v_url,
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'X-Internal-Token', v_internal_token
        ),
        body := v_payload,
        timeout_milliseconds := 15000
      ) into v_request_id;

      org_id := v_sub.org_id;
      sent := v_request_id is not null;
    else
      org_id := v_sub.org_id;
      sent := false;
    end if;

    return next;
  end loop;

  return;
end;
$$;

grant execute on function public.auto_suspend_overdue_orgs() to service_role;

do $cron_setup_suspend$
begin
  if exists (select 1 from cron.job where jobname = 'auto-suspend-overdue-orgs') then
    perform cron.unschedule('auto-suspend-overdue-orgs');
  end if;
  perform cron.schedule(
    'auto-suspend-overdue-orgs',
    '0 * * * *',
    'select public.auto_suspend_overdue_orgs();'
  );
end
$cron_setup_suspend$;

-- ============================================================
-- 2. Auto-reativação — trigger no pagamento confirmado
-- ============================================================
create or replace function public.auto_unsuspend_on_payment_recovered()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, vault
as $$
declare
  v_org            record;
  v_url            text;
  v_internal_token text;
  v_payload        jsonb;
begin
  select id, suspended_at, suspended_by into v_org
  from public.organizations
  where id = new.org_id;

  -- Só age se a org estiver suspensa E a suspensão for automática
  -- (suspended_by IS NULL). Suspensão manual de admin (abuso etc.) nunca é
  -- desfeita por este trigger, mesmo que o pagamento volte a ficar ativo.
  if v_org.suspended_at is null or v_org.suspended_by is not null then
    return new;
  end if;

  update public.organizations
  set suspended_at = null,
      suspended_reason = null,
      suspended_by = null
  where id = v_org.id;

  select decrypted_secret into v_url
  from vault.decrypted_secrets where name = 'transactional_url' limit 1;
  select decrypted_secret into v_internal_token
  from vault.decrypted_secrets where name = 'internal_function_token' limit 1;

  if v_url is not null and v_internal_token is not null and length(v_url) > 0 and length(v_internal_token) > 0 then
    v_payload := jsonb_build_object(
      'type', 'account_reactivated',
      'org_id', v_org.id
    );
    perform net.http_post(
      url := v_url,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'X-Internal-Token', v_internal_token
      ),
      body := v_payload,
      timeout_milliseconds := 15000
    );
  end if;

  return new;
end;
$$;

drop trigger if exists trg_auto_unsuspend_on_payment_recovered on public.subscriptions;
create trigger trg_auto_unsuspend_on_payment_recovered
  after update of status on public.subscriptions
  for each row
  when (new.status = 'active' and old.status is distinct from new.status)
  execute function public.auto_unsuspend_on_payment_recovered();
