-- =============================================================================
-- Migration 213: Campo niche em profiles para modo nicho no onboarding
-- Criado em: 2026-06-17
-- Permite identificar o segmento de atuação do usuário (contador, advogado,
-- dentista, consultor) para sugerir templates e monitores Radar pré-configurados.
-- =============================================================================

ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS niche text
    CHECK (niche IS NULL OR niche IN ('contador', 'advogado', 'dentista', 'consultor'));

COMMENT ON COLUMN profiles.niche IS
  'Nicho de atuação do usuário; null = não informado. Usado para sugerir templates e Radar.';
