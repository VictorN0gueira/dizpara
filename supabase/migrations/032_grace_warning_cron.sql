-- Migration 032 — Email de aviso quando faltam 24h pra suspensao por inadimplencia
--
-- Quando uma fatura Stripe falha, o stripe-webhook seta grace_period_end =
-- now() + 3 dias na subscription. O AppLayout bloqueia o user quando
-- grace_period_end ja passou (isOverdue).
--
-- Aqui adicionamos um aviso por email 24h ANTES da suspensao:
-- - Coluna grace_warning_sent_at evita duplicar envio caso o cron rode varias vezes
-- - Funcao trigger_grace_warnings() busca subscriptions em risco e dispara
--   pg_net.http_post pra Edge Function send-transactional-email
-- - Cron job roda 1x por hora — se cair fora do janela exata, ainda dispara
--   antes da suspensao porque o filtro eh "entre 0 e 24h restantes"

-- ============================================================
-- 1. Coluna pra trackear envio (evita duplicar)
-- ============================================================
alter table public.subscriptions
  add column if not exists grace_warning_sent_at timestamptz;

-- Reset do flag quando grace_period_end muda (novo ciclo de inadimplencia).
-- Sem isso, se o user atrasar pagamento de novo, nao receberia novo aviso.
create or replace function public.reset_grace_warning_on_grace_change()
returns trigger language plpgsql as $$
begin
  if new.grace_period_end is distinct from old.grace_period_end then
    new.grace_warning_sent_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_reset_grace_warning on public.subscriptions;
create trigger trg_reset_grace_warning
  before update of grace_period_end on public.subscriptions
  for each row execute function public.reset_grace_warning_on_grace_change();

-- ============================================================
-- 2. Funcao que dispara avisos pendentes
-- ============================================================
-- Le service_role + URL via Vault. Os secrets sao inseridos uma vez
-- via Management API (fora desta migration pra nao versionar segredos):
--   select vault.create_secret('<service_role>', 'service_role_key');
--   select vault.create_secret('<edge fn url>', 'transactional_url');

create or replace function public.trigger_grace_warnings()
returns table(org_id uuid, sent boolean, http_status int)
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
begin
  -- Le secrets do vault. transactional_url = URL da edge function.
  -- internal_function_token = token custom batido contra INTERNAL_FUNCTION_TOKEN
  -- na edge function (mesmo pattern do run-scheduled-searches).
  select decrypted_secret into v_url
  from vault.decrypted_secrets where name = 'transactional_url' limit 1;
  select decrypted_secret into v_internal_token
  from vault.decrypted_secrets where name = 'internal_function_token' limit 1;

  if v_url is null or v_internal_token is null or length(v_url) = 0 or length(v_internal_token) = 0 then
    raise exception 'Vault secret "transactional_url" ou "internal_function_token" ausente. Crie via vault.create_secret(...)';
  end if;

  -- Busca subscriptions:
  -- - status = 'past_due' (cobrança falhou, grace iniciado)
  -- - grace_period_end no futuro mas em <= 24h
  -- - ainda nao enviamos o aviso deste ciclo
  -- - tem stripe_subscription_id (sub real, nao a default 'trialing' do signup)
  for v_sub in
    select s.org_id, s.plan, s.grace_period_end
    from public.subscriptions s
    where s.status = 'past_due'
      and s.stripe_subscription_id is not null
      and s.grace_period_end is not null
      and s.grace_period_end > now()
      and s.grace_period_end <= now() + interval '24 hours'
      and s.grace_warning_sent_at is null
  loop
    v_payload := jsonb_build_object(
      'type', 'grace_warning',
      'org_id', v_sub.org_id,
      'plan', v_sub.plan,
      'grace_end_date', v_sub.grace_period_end
    );

    -- pg_net eh async — http_post retorna id da request, response chega depois.
    -- Nao bloqueamos esperando — se o email falhar, log fica em net._http_response
    -- e o cron tenta de novo na proxima hora (grace_warning_sent_at ainda null).
    -- IMPORTANTE: so marcamos como enviado se http_post retornou ID valido
    -- (significa que a request foi enfileirada — nao garante 200, mas garante
    -- que tentou). Se falhar de verdade, ops verifica logs e zera o campo.
    select net.http_post(
      url := v_url,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'X-Internal-Token', v_internal_token
      ),
      body := v_payload,
      timeout_milliseconds := 15000
    ) into v_request_id;

    if v_request_id is not null then
      update public.subscriptions
      set grace_warning_sent_at = now()
      where subscriptions.org_id = v_sub.org_id;

      org_id := v_sub.org_id;
      sent := true;
      http_status := null;
      return next;
    else
      org_id := v_sub.org_id;
      sent := false;
      http_status := null;
      return next;
    end if;
  end loop;

  return;
end;
$$;

grant execute on function public.trigger_grace_warnings() to service_role;

-- ============================================================
-- 3. Cron job — roda toda hora cheia
-- ============================================================
-- Toda hora cobre 24 oportunidades por dia. Quando uma sub entra no
-- range "<= 24h pra suspensao" e ainda nao recebeu aviso, dispara.

do $cron_setup$
begin
  -- Idempotente: drop se existir
  if exists (select 1 from cron.job where jobname = 'grace-period-warnings') then
    perform cron.unschedule('grace-period-warnings');
  end if;
  perform cron.schedule(
    'grace-period-warnings',
    '0 * * * *',
    'select public.trigger_grace_warnings();'
  );
end
$cron_setup$;
