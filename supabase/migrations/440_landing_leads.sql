-- Frente 1 de 3 (captura de lead/newsletter): tabela nova, separada de
-- blog_subscribers porque é público diferente (interesse comercial vindo da
-- Landing, não leitor de blog). subscribed_newsletter já nasce pensando na
-- Frente 2 (mesmo conceito lá vira uma coluna em profiles pra quem já é
-- cliente).
CREATE TABLE public.landing_leads (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                 text NOT NULL UNIQUE,
  captured_at           timestamptz NOT NULL DEFAULT now(),
  subscribed_newsletter boolean NOT NULL DEFAULT true,
  unsubscribed          boolean NOT NULL DEFAULT false,
  source                text NOT NULL DEFAULT 'landing_footer'
);

-- Sem policy de leitura pública — só a Edge Function (service_role) escreve
-- e lê. Nenhuma UI hoje precisa ler essa tabela (fica pra Frente 3).
ALTER TABLE public.landing_leads ENABLE ROW LEVEL SECURITY;
