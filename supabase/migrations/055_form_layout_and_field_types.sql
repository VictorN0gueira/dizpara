-- Migration 055: Layout step-by-step e novos tipos de campo nos formulários de captura
--
-- 1. Adiciona coluna layout ('classic' | 'step') em capture_forms
-- 2. Atualiza a view capture_forms_public para expor layout
-- (Propriedades extras por campo — description, scale, multi_select, max_length —
--  vivem em JSONB e não requerem alteração de schema)

-- 1. Nova coluna layout
alter table public.capture_forms
  add column if not exists layout text not null default 'classic'
  check (layout in ('classic', 'step'));

-- 2. Recriar view pública incluindo layout
-- (a view já existia sem a coluna; recriar com SECURITY INVOKER é seguro)
create or replace view public.capture_forms_public as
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
    confirmation_message,
    redirect_url,
    active,
    layout
  from public.capture_forms
  where active = true;
