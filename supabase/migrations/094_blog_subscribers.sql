-- Newsletter subscribers do Blog DizPara
CREATE TABLE IF NOT EXISTS public.blog_subscribers (
  id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  email          TEXT        UNIQUE NOT NULL,
  subscribed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  unsubscribed   BOOLEAN     NOT NULL DEFAULT false,
  unsubscribed_at TIMESTAMPTZ
);

ALTER TABLE public.blog_subscribers ENABLE ROW LEVEL SECURITY;

-- Somente service_role acessa — formulário público passa pela edge function
-- (que usa service_role internamente); nenhum acesso anon/authenticated direto.
