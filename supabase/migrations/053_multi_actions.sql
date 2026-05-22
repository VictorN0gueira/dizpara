-- Migration 053: Multi-action triggers
-- Adiciona coluna actions (array de ações) ao trigger, mantendo action_type/action_payload
-- para retrocompatibilidade. Quando actions não está vazio, o trigger-processor
-- usa esse array; caso contrário, usa a ação única herdada.

ALTER TABLE public.triggers
  ADD COLUMN IF NOT EXISTS actions JSONB NOT NULL DEFAULT '[]'::jsonb;
