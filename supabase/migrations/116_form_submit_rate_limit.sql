-- SECURITY: o endpoint público submit-capture-form não tinha rate limiting. Como a URL
-- /f/<slug> é pública e descobrível, um atacante podia floodar leads falsos (com emails
-- distintos, driblando o dedup) — poluindo a lista da vítima E disparando as automações
-- dela (qualificação por IA = custo, envio de WhatsApp = risco de ban).
--
-- Limiter genérico, atômico (upsert + janela deslizante simples). Reutilizável por outros
-- endpoints. SECURITY DEFINER; só service_role executa (edge functions).

create table if not exists public.rate_limit_counters (
  key           text primary key,
  count         integer not null default 0,
  window_start  timestamptz not null default now()
);

alter table public.rate_limit_counters enable row level security;
-- sem policy = default-deny (só service_role/postgres acessa)

create or replace function public.check_rate_limit(p_key text, p_max integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  insert into public.rate_limit_counters (key, count, window_start)
  values (p_key, 1, now())
  on conflict (key) do update set
    count = case
      when public.rate_limit_counters.window_start < now() - make_interval(secs => p_window_seconds)
        then 1
      else public.rate_limit_counters.count + 1
    end,
    window_start = case
      when public.rate_limit_counters.window_start < now() - make_interval(secs => p_window_seconds)
        then now()
      else public.rate_limit_counters.window_start
    end
  returning count into v_count;

  return v_count <= p_max;  -- true = dentro do limite; false = estourou
end;
$$;

revoke execute on function public.check_rate_limit(text, integer, integer) from anon, authenticated, public;
grant execute on function public.check_rate_limit(text, integer, integer) to service_role;
