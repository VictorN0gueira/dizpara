-- Blog posts table — permite atualizar artigos em tempo real sem re-deploy
CREATE TABLE IF NOT EXISTS public.blog_posts (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        TEXT        UNIQUE NOT NULL,
  category    TEXT        NOT NULL,
  title       TEXT        NOT NULL,
  excerpt     TEXT        NOT NULL,
  read_time   TEXT        NOT NULL,
  date        DATE        NOT NULL,
  color       TEXT        NOT NULL DEFAULT '#09C0E0',
  content     TEXT        NOT NULL DEFAULT '',
  published   BOOLEAN     NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.blog_posts ENABLE ROW LEVEL SECURITY;

-- Qualquer pessoa pode ler posts publicados (blog é público)
CREATE POLICY "Public read blog_posts"
  ON public.blog_posts
  FOR SELECT
  USING (published = true);
