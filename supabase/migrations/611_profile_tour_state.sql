-- Migration 611: tour guiado — estado de progresso por usuário
-- NULL = nunca interagiu com o tour; timestamp = concluiu/pulou naquele momento.
-- tour_version_seen guarda qual TOUR_VERSION (src/features/tour/tour-steps.ts)
-- o usuário já viu, pra mostrar aviso de "novidades" quando ela mudar.
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS tour_completed_at timestamptz DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS tour_skipped_at   timestamptz DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS tour_version_seen text        DEFAULT NULL;
