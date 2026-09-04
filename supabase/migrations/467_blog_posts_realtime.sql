-- Achado real na verificação ao vivo do tempo real do painel /admin/blog
-- (2026-09-03): AdminBlog.tsx assina postgres_changes em blog_posts, mas a
-- tabela nunca tinha sido adicionada à publicação supabase_realtime -- sem
-- isso o Postgres nunca envia o evento de replicação lógica pro serviço de
-- Realtime, e a assinatura no cliente fica inerte (sem erro, só nunca
-- recebe nada). Mesma classe de bug já corrigida antes nesta base pra
-- `leads` (068), `campaigns` (174), `pipeline_stages` (332), entre outras
-- listadas em 365_fix_inert_realtime_listeners.sql.
--
-- Confirmado ao vivo: um UPDATE direto via SQL no título de um post não
-- refletia no painel admin sem refresh manual antes desta migration.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'blog_posts'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.blog_posts;
  END IF;
END $$;
