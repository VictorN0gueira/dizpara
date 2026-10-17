-- Migration 612: tour guiado — quem já tem conta não recebe o tour automático
--
-- A 611 criou as colunas do tour sem backfill: todo perfil existente ficou com
-- tour_completed_at e tour_skipped_at NULL, que o frontend (TourGate) lê como
-- "nunca viu o tour" e abre o overlay no próximo login. O tour automático é
-- para o PRIMEIRO acesso de conta nova, não para quem já usa a plataforma
-- (inclusive clientes pagantes). Marcar como "pulado" tira só o auto-início:
-- "Refazer o tour" na Central de Ajuda continua funcionando, porque limpa o
-- pulo (clearSkip) e inicia o tour sem olhar estas colunas.
--
-- Ordem de deploy: 611 → 612 → frontend. Com o frontend no ar antes desta
-- migration, os usuários existentes veriam o tour automático.
--
-- Pode rodar de novo sem efeito colateral: só toca quem nunca interagiu com o
-- tour (as duas colunas NULL), então não sobrescreve quem já concluiu/pulou.
-- Efeito lateral conhecido: o trigger profiles_updated_at (migration 001)
-- atualiza profiles.updated_at das linhas tocadas (nada no app lê essa coluna).

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'tour_skipped_at'
  ) THEN
    RAISE EXCEPTION 'Migration 612 depende da 611 (colunas do tour em profiles): aplique a 611 antes.';
  END IF;
END $$;

UPDATE public.profiles
SET tour_skipped_at = now()
WHERE tour_skipped_at IS NULL
  AND tour_completed_at IS NULL;
