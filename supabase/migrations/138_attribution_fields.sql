-- Migration 138: Rastreamento de autoria em campanhas, formulários, listas e automações

-- Campanhas
ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS started_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Formulários de captura
ALTER TABLE public.capture_forms
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Listas inteligentes
ALTER TABLE public.smart_lists
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Automações / triggers
ALTER TABLE public.triggers
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;
