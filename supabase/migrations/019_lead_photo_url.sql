-- Adiciona coluna photo_url na tabela leads (URL permanente do Google CDN)
alter table public.leads add column if not exists photo_url text;
