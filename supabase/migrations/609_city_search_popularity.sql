-- Busca de leads: autocomplete IBGE + raio visual (2026-10-16). Contador
-- ANÔNIMO de "cidades mais buscadas" pro painel da tela de busca -- zero
-- org_id/user_id/niche, só (codigo_ibge, mes, contagem). Pedido explícito do
-- dono: nunca mostrar quem pesquisou nem o que pesquisou.
--
-- Confirmado AO VIVO (2026-10-16, antes de escrever esta migration) que o
-- default ACL do schema public concede GRANT de tabela e EXECUTE de função a
-- anon/authenticated automaticamente em objeto NOVO (pg_default_acl,
-- defaclobjtype='r'/'f') -- por isso toda função abaixo tem REVOKE EXECUTE
-- explícito nomeando PUBLIC, anon E authenticated (CLAUDE.md: revogar só de
-- PUBLIC é no-op quando anon/authenticated herdam grant próprio via
-- ALTER DEFAULT PRIVILEGES, não de PUBLIC). Já a TABELA não precisa de
-- REVOKE explícito -- RLS habilitada sem nenhuma policy já bloqueia
-- anon/authenticated (mesmo padrão de rate_limit_counters, migration 116);
-- service_role tem BYPASSRLS no Supabase, então não precisa de policy
-- própria pra ler/escrever.

create table public.city_search_popularity (
  codigo_ibge   text not null,
  month_key     text not null,  -- 'YYYY-MM' em America/Sao_Paulo
  search_count  bigint not null default 0,
  updated_at    timestamptz not null default now(),
  primary key (codigo_ibge, month_key)
);

alter table public.city_search_popularity enable row level security;
-- sem policy = default-deny pra anon/authenticated.

-- RPC privada (upsert atômico), chamada só por collect-leads/index.ts
-- quando uma busca entrega >=1 lead novo. Mesmo padrão de contador atômico
-- de check_rate_limit (migration 116).
create function public.increment_city_search_popularity(p_codigo_ibge text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.city_search_popularity (codigo_ibge, month_key, search_count)
  values (p_codigo_ibge, to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM'), 1)
  on conflict (codigo_ibge, month_key)
  do update set search_count = city_search_popularity.search_count + 1,
                updated_at = now();
end;
$$;

revoke execute on function public.increment_city_search_popularity(text) from public, anon, authenticated;
grant execute on function public.increment_city_search_popularity(text) to service_role;

-- RPC pública de LEITURA (top N do mês atual) -- alimenta o painel "Top
-- cidades" na tela de busca (Fase 7). Teto de 50 no LIMIT evita abuso de
-- p_limit absurdo; só agregado, nunca linha individual de busca.
create function public.get_top_cities_this_month(p_limit int default 10)
returns table(codigo_ibge text, search_count bigint)
language sql
stable
security definer
set search_path = public
as $$
  select codigo_ibge, search_count
  from public.city_search_popularity
  where month_key = to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM')
  order by search_count desc, codigo_ibge asc
  limit least(coalesce(p_limit, 10), 50);
$$;

revoke execute on function public.get_top_cities_this_month(int) from public, anon, authenticated;
grant execute on function public.get_top_cities_this_month(int) to authenticated;

-- Purge mensal de meses antigos (>24 meses) -- inline no cron, sem função
-- separada (mesmo padrão de dizpara-lead-enrichment-cleanup, migration 605).
-- unschedule POR ID (CLAUDE.md): cron.unschedule('nome' text) é no-op
-- silencioso quando o job pertence a outro usuário (todo cron deste projeto
-- é criado como 'postgres', migrations rodam como supabase_admin/root).
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'dizpara-purge-city-search-popularity';

SELECT cron.schedule(
  'dizpara-purge-city-search-popularity',
  '0 4 2 * *',  -- dia 2 de cada mês, 04:00 UTC
  $$
  delete from public.city_search_popularity
  where month_key < to_char((now() at time zone 'America/Sao_Paulo') - interval '24 months', 'YYYY-MM');
  $$
);
