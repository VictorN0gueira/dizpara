-- Migration 240: Adicionar 'muito_lento' ao CHECK constraint de send_speed
-- O valor 'muito_lento' (Máx. Seguro, ~30 min/msg) foi adicionado na UI mas faltava no banco.

-- Remover constraint existente e recriar com o valor adicional
ALTER TABLE public.campaigns
  DROP CONSTRAINT IF EXISTS campaigns_send_speed_check;

ALTER TABLE public.campaigns
  ADD CONSTRAINT campaigns_send_speed_check
    CHECK (send_speed IN ('muito_lento', 'lento', 'medio', 'rapido'));
