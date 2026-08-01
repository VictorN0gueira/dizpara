-- Achado 15.7 (Ultimate Code Review): a view pública `capture_forms_public`
-- expunha `confirmation_message` e `redirect_url` a QUALQUER visitante
-- anônimo, antes mesmo de submeter o formulário — dados de pós-envio sem
-- uso legítimo nessa etapa. `submit-capture-form` já busca e devolve os
-- dois campos na própria resposta do envio (index.ts:479-480), e
-- `CaptureFormPublic.tsx` já consome `data.confirmation_message`/
-- `data.redirect_url` dessa resposta (não do form pré-carregado) — ou
-- seja, a exposição na view de leitura era pura sobra sem consumidor real,
-- deixando um scraper/concorrente ler a mensagem de confirmação e a URL de
-- redirecionamento de qualquer formulário sem nunca enviar nada.

-- CREATE OR REPLACE VIEW não aceita remover colunas de uma view existente
-- ("cannot drop columns from view") — precisa DROP + CREATE, igual ao
-- padrão já usado na 051. Isso reseta os grants da view (privilégios não
-- sobrevivem a um DROP), então precisa reconceder explicitamente a anon/
-- authenticated, iguais aos da 051.
drop view if exists public.capture_forms_public;

create view public.capture_forms_public as
  select
    id,
    slug,
    title,
    subtitle,
    description,
    fields,
    theme_color,
    background_color,
    button_text,
    active,
    layout
  from public.capture_forms
  where active = true;

grant select on public.capture_forms_public to anon;
grant select on public.capture_forms_public to authenticated;
