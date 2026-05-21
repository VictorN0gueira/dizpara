-- Migration 049: Campos adicionais para personalização do formulário público
ALTER TABLE public.capture_forms
  ADD COLUMN IF NOT EXISTS button_text      TEXT NOT NULL DEFAULT 'Enviar',
  ADD COLUMN IF NOT EXISTS background_color TEXT NOT NULL DEFAULT '#F8F9FA',
  ADD COLUMN IF NOT EXISTS subtitle         TEXT;
