-- Adiciona coluna attempted_at para rastrear tentativas de envio antes da chamada à API.
-- Reduz janela de duplicação em caso de crash/timeout da Edge Function.
ALTER TABLE public.campaign_recipients
  ADD COLUMN IF NOT EXISTS attempted_at timestamptz;
