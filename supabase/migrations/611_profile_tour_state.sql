-- Migration 611: tour guiado — estado de progresso por usuário
-- NULL = nunca interagiu com o tour; timestamp = concluiu/pulou naquele momento.
-- tour_version_seen guarda qual TOUR_VERSION (src/features/tour/tour-steps.tsx)
-- o usuário já viu; reservado para um eventual aviso de novidades do tour,
-- ainda não implementado (hoje só é gravado ao concluir).
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS tour_completed_at timestamptz DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS tour_skipped_at   timestamptz DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS tour_version_seen text        DEFAULT NULL;
