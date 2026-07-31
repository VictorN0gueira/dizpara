-- Migration 068: adiciona leads à publicação supabase_realtime
--
-- A tabela leads não estava na publicação, por isso eventos de UPDATE
-- (ex: mudança de status via trigger-processor) nunca chegavam ao frontend.
-- A notificação aparecia (tabela notifications estava na publicação), mas
-- o card no Pipeline Kanban só atualizava após reload manual.

-- Ultimate Code Review Fase 0.4: guarda de idempotência (ver 174).
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'leads'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.leads;
  END IF;
END $$;
