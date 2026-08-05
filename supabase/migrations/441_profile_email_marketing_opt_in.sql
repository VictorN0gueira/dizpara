-- Frente 2 de 3 (preferência de e-mail marketing) — usuário já cliente
-- controla se quer receber e-mails de novidades/promoções da DizPara.
-- Diferente de theme_preference (migration 436, nullable — "ainda não
-- escolheu" é válido), aqui sempre existe um valor: todo perfil nasce
-- com true (opt-in por padrão, decisão do usuário confirmada no
-- brainstorming — mesmo espírito de "captação ampla + opt-out fácil" já
-- usado no blog/Landing). Não afeta e-mails transacionais da conta nem
-- as campanhas que o cliente dispara pros próprios leads dele.
ALTER TABLE public.profiles
  ADD COLUMN email_marketing_opt_in boolean NOT NULL DEFAULT true;
