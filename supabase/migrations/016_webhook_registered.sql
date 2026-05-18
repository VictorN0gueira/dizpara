-- Adiciona coluna para rastrear se o webhook de automações foi registrado na instância
alter table public.whatsapp_instances
  add column if not exists webhook_registered boolean not null default false;
