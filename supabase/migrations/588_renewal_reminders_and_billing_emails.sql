-- Migration 588 — Lembretes de renovação (7 dias e 1 dia antes) + preço real da assinatura
--
-- CAUSA RAIZ: o cliente só descobria a renovação quando o cartão já tinha sido
-- debitado (nenhum e-mail antes da cobrança) — gatilho clássico de pedido de
-- reembolso e contestação. Além disso, o preço mostrado na tela e nos e-mails
-- vinha de constantes fixas no código (R$187 pro Starter), errado pra quem
-- assinou num price legado (R$147). Aqui:
--   1. subscriptions guarda o preço REAL recorrente (valor, moeda, intervalo),
--      gravado pelo stripe-webhook a partir do price da assinatura no Stripe.
--   2. Duas flags idempotentes (7d/1d) + trigger que as zera quando
--      current_period_end muda (novo ciclo = novos lembretes).
--   3. trigger_renewal_reminders() varre subscriptions e dispara
--      send-transactional-email (type 'renewal_reminder') via pg_net; um cron
--      diário às 12:00 UTC (09:00 em Brasília) chama a função.
--
-- Molde: 032_grace_warning_cron.sql (Vault + X-Internal-Token + flag *_sent_at)
-- e 212_weekly_report.sql (REVOKE/GRANT). O padrão de unschedule NÃO é o de
-- 032/212 (cron.unschedule('nome') é no-op silencioso aqui, ver CLAUDE.md):
-- busca o jobid e remove por ele, como na migration 494.

-- ============================================================
-- 1. Colunas
-- ============================================================
alter table public.subscriptions
  add column if not exists price_amount_cents integer,
  add column if not exists price_currency text,
  add column if not exists price_interval text,
  add column if not exists renewal_reminder_7d_sent_at timestamptz,
  add column if not exists renewal_reminder_1d_sent_at timestamptz;

comment on column public.subscriptions.price_amount_cents is
  'Valor recorrente real da assinatura (unit_amount do price no Stripe), em centavos. NULL = ainda não gravado pelo webhook OU assinatura com cupom de desconto (o unit_amount ignora cupom): a tela cai no mapa de preços do plano e o e-mail de lembrete OMITE o valor.';
comment on column public.subscriptions.price_interval is
  'Intervalo do price no Stripe (month | year). Sem ele um plano anual seria exibido como "/mês".';

-- ============================================================
-- 2. Reset das flags quando o ciclo muda
-- ============================================================
-- Só quando current_period_end MUDA de fato (o webhook regrava o mesmo valor em
-- vários eventos; sem o is distinct from isso zeraria as flags a cada evento e
-- reenviaria o lembrete). Trigger separado do reset de grace_period_end (032).
create or replace function public.reset_renewal_reminders_on_period_change()
returns trigger language plpgsql as $$
begin
  if new.current_period_end is distinct from old.current_period_end then
    new.renewal_reminder_7d_sent_at := null;
    new.renewal_reminder_1d_sent_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_reset_renewal_reminders on public.subscriptions;
create trigger trg_reset_renewal_reminders
  before update of current_period_end on public.subscriptions
  for each row execute function public.reset_renewal_reminders_on_period_change();

-- ============================================================
-- 3. Função que dispara os lembretes pendentes
-- ============================================================
-- Janela por DIAS DE CALENDÁRIO em America/Sao_Paulo (não por horas corridas):
--   * 7d: faltam de 2 a 7 dias  → "renova em N dias"
--   * 1d: faltam 0 ou 1 dia e a renovação ainda não aconteceu → "amanhã"/"hoje"
-- Por horas corridas, uma assinatura já perto da renovação (ou um cron que
-- falhou um dia) receberia os DOIS e-mails de uma vez, e o de "1 dia" poderia
-- sair no mesmo dia da cobrança. Os dois conjuntos são disjuntos: nenhuma
-- assinatura entra nos dois no mesmo run.
--
-- Só assinaturas reais e ativas que vão renovar:
--   * status = 'active' (past_due já tem aviso próprio; trialing tem o do Stripe)
--   * cancel_at_period_end = false (quem já decidiu cancelar não precisa do aviso)
--   * stripe_subscription_id real (exclui sentinelas admin_trial_/admin_grant_)
--   * org não suspensa
-- Secrets via Vault (mesmos de 032: transactional_url, internal_function_token).
create or replace function public.trigger_renewal_reminders()
returns table(org_id uuid, reminder text, days_until int, sent boolean)
language plpgsql
security definer
set search_path = public, extensions, vault
as $$
declare
  v_sub            record;
  v_url            text;
  v_internal_token text;
  v_request_id     bigint;
  v_kind           text;
begin
  select decrypted_secret into v_url
  from vault.decrypted_secrets where name = 'transactional_url' limit 1;
  select decrypted_secret into v_internal_token
  from vault.decrypted_secrets where name = 'internal_function_token' limit 1;

  if v_url is null or v_internal_token is null or length(v_url) = 0 or length(v_internal_token) = 0 then
    raise exception 'Vault secret "transactional_url" ou "internal_function_token" ausente. Crie via vault.create_secret(...)';
  end if;

  for v_sub in
    select s.org_id,
           s.plan,
           s.current_period_end,
           (s.current_period_end at time zone 'America/Sao_Paulo')::date
             - (now() at time zone 'America/Sao_Paulo')::date as days_left,
           case
             when (s.current_period_end at time zone 'America/Sao_Paulo')::date
                    - (now() at time zone 'America/Sao_Paulo')::date between 2 and 7
                  and s.renewal_reminder_7d_sent_at is null then '7d'
             when (s.current_period_end at time zone 'America/Sao_Paulo')::date
                    - (now() at time zone 'America/Sao_Paulo')::date between 0 and 1
                  and s.renewal_reminder_1d_sent_at is null then '1d'
           end as kind
    from public.subscriptions s
    join public.organizations o on o.id = s.org_id
    where s.status = 'active'
      and s.cancel_at_period_end = false
      and s.stripe_subscription_id is not null
      and s.stripe_subscription_id not like 'admin\_%'
      and s.current_period_end is not null
      and s.current_period_end > now()
      and o.suspended_at is null
    -- Duas execuções simultâneas (cron + chamada manual) não pegam a mesma linha
    -- (SKIP LOCKED) e o webhook de renovação espera a transação curta terminar.
    -- NO KEY UPDATE, não UPDATE: não conflita com o KEY SHARE das FKs (CLAUDE.md).
    for no key update of s skip locked
  loop
    v_kind := v_sub.kind;
    continue when v_kind is null;

    -- pg_net é assíncrono: http_post devolve o id da request enfileirada. Só
    -- marcamos como enviado se enfileirou (mesmo critério de 032) — se a Edge
    -- Function falhar depois, o log fica em net._http_response.
    select net.http_post(
      url := v_url,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'X-Internal-Token', v_internal_token
      ),
      body := jsonb_build_object(
        'type', 'renewal_reminder',
        'org_id', v_sub.org_id,
        'plan', v_sub.plan,
        'current_period_end', v_sub.current_period_end,
        'days_until', v_sub.days_left
      ),
      timeout_milliseconds := 15000
    ) into v_request_id;

    -- A marcação confere o ciclo que originou o envio (current_period_end) e que a
    -- flag continua vazia: se o webhook de renovação trocou o período entre o
    -- SELECT e este UPDATE, a flag NÃO pode ser gravada no ciclo novo (suprimiria
    -- o lembrete do mês seguinte).
    if v_request_id is not null then
      if v_kind = '7d' then
        update public.subscriptions
          set renewal_reminder_7d_sent_at = now()
          where subscriptions.org_id = v_sub.org_id
            and subscriptions.current_period_end = v_sub.current_period_end
            and subscriptions.renewal_reminder_7d_sent_at is null;
      else
        update public.subscriptions
          set renewal_reminder_1d_sent_at = now()
          where subscriptions.org_id = v_sub.org_id
            and subscriptions.current_period_end = v_sub.current_period_end
            and subscriptions.renewal_reminder_1d_sent_at is null;
      end if;
    end if;

    org_id := v_sub.org_id;
    reminder := v_kind;
    days_until := v_sub.days_left;
    sent := v_request_id is not null;
    return next;
  end loop;

  return;
end;
$$;

-- Nomear as TRÊS roles: REVOKE só de PUBLIC é no-op neste projeto (default
-- privileges do schema public dão EXECUTE direto a anon/authenticated).
revoke all on function public.trigger_renewal_reminders() from public, anon, authenticated;
grant execute on function public.trigger_renewal_reminders() to service_role;

revoke all on function public.reset_renewal_reminders_on_period_change() from public, anon, authenticated;

-- ============================================================
-- 4. Cron — diário às 12:00 UTC (09:00 em Brasília)
-- ============================================================
-- Remove TODOS os jobs com esse nome, por jobid (cron.unschedule('nome') é no-op
-- quando chamado fora do role dono do job), recria e CONFIRMA no fim que sobrou
-- exatamente 1 — senão a migration inteira falha (uma duplicata mandaria o mesmo
-- lembrete duas vezes).
do $cron_setup$
declare
  v_jobid bigint;
  v_count int;
begin
  for v_jobid in select jobid from cron.job where jobname = 'dizpara-renewal-reminders' loop
    perform cron.unschedule(v_jobid);
  end loop;
  perform cron.schedule(
    'dizpara-renewal-reminders',
    '0 12 * * *',
    'select public.trigger_renewal_reminders();'
  );
  select count(*) into v_count from cron.job where jobname = 'dizpara-renewal-reminders';
  if v_count <> 1 then
    raise exception 'migration 588: esperava exatamente 1 job "dizpara-renewal-reminders", encontrei %', v_count;
  end if;
end
$cron_setup$;

notify pgrst, 'reload schema';
