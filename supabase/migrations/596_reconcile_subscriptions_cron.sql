-- 596: cron da reconciliacao de assinatura com o Stripe (Fase C, 2026-10-05).
--
-- Chama a Edge Function `reconcile-subscriptions` a cada 30 min (token interno). A funcao so age sobre
-- assinaturas Stripe reais (`sub_...`) cujo periodo ja acabou ha mais de 24 h ou que estao bloqueadas (alerta);
-- em sincronia nao faz nada. Detalhes e a regra "so no sentido seguro" em
-- supabase/functions/_shared/subscription-reconcile.ts.
--
-- URL derivada do secret `transactional_url` (mesmo host das demais Edge Functions chamadas por cron), trocando o
-- caminho final: evita criar mais um secret so para o host. Se o secret nao tiver o formato esperado, a funcao
-- FALHA ALTO em vez de chamar uma URL errada.
--
-- Ordem de deploy: a Edge Function + _shared JA estao no servidor antes desta migration (senao o cron chamaria uma
-- funcao inexistente e o painel mostraria "Sucesso": pg_net so enfileira).

create or replace function public.trigger_reconcile_subscriptions()
returns bigint
language plpgsql
security definer
set search_path = public, extensions, vault
as $$
declare
  v_base           text;
  v_url            text;
  v_internal_token text;
  v_request_id     bigint;
begin
  select decrypted_secret into v_base from vault.decrypted_secrets where name = 'transactional_url' limit 1;
  select decrypted_secret into v_internal_token from vault.decrypted_secrets where name = 'internal_function_token' limit 1;

  if v_base is null or v_internal_token is null or length(v_base) = 0 or length(v_internal_token) = 0 then
    raise exception 'Vault secret "transactional_url" ou "internal_function_token" ausente. Crie via vault.create_secret(...)';
  end if;

  v_url := regexp_replace(v_base, '/send-transactional-email/?$', '/reconcile-subscriptions');
  if v_url = v_base then
    raise exception 'transactional_url nao termina em /send-transactional-email: nao da para derivar a URL da reconcile-subscriptions';
  end if;

  -- pg_net e assincrono: http_post devolve o id da request enfileirada.
  select net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Internal-Token', v_internal_token),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  ) into v_request_id;

  return v_request_id;
end;
$$;

-- Nomear as TRES roles: REVOKE so de PUBLIC e no-op neste projeto (default privileges do schema public).
revoke all on function public.trigger_reconcile_subscriptions() from public, anon, authenticated;
grant execute on function public.trigger_reconcile_subscriptions() to service_role;

-- Job por jobid (cron.unschedule('nome') e no-op fora do role dono do job; ver CLAUDE.md). A migration FALHA se
-- nao sobrar exatamente 1 job com este nome (uma duplicata chamaria o Stripe em dobro).
do $cron_setup$
declare
  v_jobid bigint;
  v_count int;
begin
  for v_jobid in select jobid from cron.job where jobname = 'reconcile-subscriptions' loop
    perform cron.unschedule(v_jobid);
  end loop;

  perform cron.schedule('reconcile-subscriptions', '*/30 * * * *', 'select public.trigger_reconcile_subscriptions();');

  select count(*) into v_count from cron.job where jobname = 'reconcile-subscriptions';
  if v_count <> 1 then
    raise exception 'cron inconsistente: reconcile-subscriptions=% (esperado 1)', v_count;
  end if;
end;
$cron_setup$;

do $verify$
begin
  if has_function_privilege('anon', 'public.trigger_reconcile_subscriptions()', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.trigger_reconcile_subscriptions()', 'EXECUTE')
     or has_function_privilege('public', 'public.trigger_reconcile_subscriptions()', 'EXECUTE') then
    raise exception 'trigger_reconcile_subscriptions ainda executavel por anon/authenticated/public';
  end if;
end;
$verify$;
