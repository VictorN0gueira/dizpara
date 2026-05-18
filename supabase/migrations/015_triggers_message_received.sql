-- Migration 015: Adiciona message_received ao constraint de event_type dos triggers
alter table public.triggers drop constraint if exists triggers_event_type_check;

alter table public.triggers add constraint triggers_event_type_check
  check (event_type in ('lead_created', 'lead_status_changed', 'scheduled', 'message_received'));
