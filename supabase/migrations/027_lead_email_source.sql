-- Rastreia a origem do email do lead. Útil pra auditoria e pra UI mostrar
-- com clareza qual veio do RDAP vs Google Maps vs entrada manual.

alter table public.leads
  add column if not exists email_source text;

comment on column public.leads.email_source is
  'Origem do email: google_maps | manual | csv | rdap | null (desconhecida)';
