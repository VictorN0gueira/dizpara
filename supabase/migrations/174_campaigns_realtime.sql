-- Migration 174: adiciona campaigns à publicação supabase_realtime
-- Necessário para que o Analytics Dashboard receba atualizações em tempo real
-- quando campanhas são criadas, enviadas ou concluídas.

ALTER TABLE public.campaigns REPLICA IDENTITY FULL;

-- Ultimate Code Review Fase 0.4 (CRÍTICO): campaigns já foi adicionada à
-- publicação supabase_realtime pela migration 005 — `ALTER PUBLICATION ...
-- ADD TABLE` sem guarda lança "relation ... is already member of publication"
-- num `supabase db reset`/ambiente novo, abortando a cadeia de migrations
-- inteira a partir daqui. Guardado com checagem em pg_publication_tables
-- (idempotente: não faz nada se a tabela já é membro).
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'campaigns'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.campaigns;
  END IF;
END $$;
