-- Cache de buscas do Google Maps por org
-- Evita chamadas de API repetidas para queries já realizadas
-- place_data guarda dados básicos (nome, endereço, rating, types) para
-- poder reinserir leads deletados sem precisar refazer o Text Search

create table if not exists public.lead_search_cache (
  id           uuid        default gen_random_uuid() primary key,
  org_id       uuid        not null references public.organizations(id) on delete cascade,
  query_hash   text        not null,   -- SHA-256 hex de "query|location"
  query_text   text        not null,
  location_text text,
  place_data   jsonb       not null default '[]', -- array de {place_id, name, formatted_address, rating, types}
  searched_at  timestamptz default now(),
  unique (org_id, query_hash)
);

create index idx_lead_search_cache_lookup on public.lead_search_cache (org_id, query_hash);

alter table public.lead_search_cache enable row level security;

create policy "org_isolation_search_cache" on public.lead_search_cache
  for all
  using  (org_id = public.my_org_id())
  with check (org_id = public.my_org_id());
