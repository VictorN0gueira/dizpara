-- Migration 068: adiciona leads à publicação supabase_realtime
--
-- A tabela leads não estava na publicação, por isso eventos de UPDATE
-- (ex: mudança de status via trigger-processor) nunca chegavam ao frontend.
-- A notificação aparecia (tabela notifications estava na publicação), mas
-- o card no Pipeline Kanban só atualizava após reload manual.

alter publication supabase_realtime add table public.leads;
