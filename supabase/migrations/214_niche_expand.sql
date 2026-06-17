-- =============================================================================
-- Migration 214: Expandir opções de nicho em profiles
-- Criado em: 2026-06-17
-- Adiciona médico, psicólogo, imobiliária, agência e escola aos nichos
-- disponíveis no seletor de onboarding.
-- =============================================================================

DO $$
DECLARE
  v_constraint text;
BEGIN
  SELECT constraint_name INTO v_constraint
  FROM information_schema.table_constraints
  WHERE table_name = 'profiles'
    AND constraint_type = 'CHECK'
    AND constraint_name LIKE '%niche%';

  IF v_constraint IS NOT NULL THEN
    EXECUTE format('ALTER TABLE profiles DROP CONSTRAINT %I', v_constraint);
  END IF;
END $$;

ALTER TABLE profiles
  ADD CONSTRAINT profiles_niche_check
  CHECK (niche IS NULL OR niche IN (
    'contador', 'advogado', 'dentista', 'consultor',
    'medico', 'psicologo', 'imobiliaria', 'agencia', 'escola'
  ));

COMMENT ON COLUMN profiles.niche IS
  'Nicho de atuação do usuário. Usado para sugerir templates e Radar.';
