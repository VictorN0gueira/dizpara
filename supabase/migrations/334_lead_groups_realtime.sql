-- Fase 9 da auditoria completa (2026-07-30, continuação): lead_groups e
-- lead_group_members nunca foram adicionadas à publicação supabase_realtime
-- (mesmo problema que 068/332 corrigiram pra leads/pipeline_stages) —
-- criar/editar/excluir grupo ou adicionar/remover membro só aparecia pra
-- outras sessões da mesma org após reload manual, sem nenhum Realtime.

-- Ultimate Code Review Fase 0.4: guarda de idempotência (ver 174).
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'lead_groups'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.lead_groups;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'lead_group_members'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.lead_group_members;
  END IF;
END $$;
