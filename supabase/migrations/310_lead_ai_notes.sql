-- =============================================================================
-- Migration 310: leads.ai_notes
--
-- Suporte à feature "Anotações da IA" (ver spec em
-- docs/superpowers/specs/2026-07-27-ai-notes-design.md). Campo paralelo a
-- `notes` (migration 039) — mesma simplicidade (text nullable, sem CHECK,
-- sem default). `notes` continua sendo a nota pessoal editável pelo usuário;
-- `ai_notes` passa a receber só o que a IA escreve automaticamente.
-- =============================================================================

ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS ai_notes text;

NOTIFY pgrst, 'reload schema';
