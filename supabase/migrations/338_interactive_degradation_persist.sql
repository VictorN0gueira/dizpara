-- Fase 6.1 do plano original (destravado 2026-07-30): todos os tiers de
-- velocidade de send-whatsapp têm batchSize=1 — cada invocação processa
-- exatamente 1 recipient (o restante do ritmo de envio é feito por fora, via
-- next_batch_at + cron auto-resume-campaigns). Isso torna o circuit-breaker
-- de degradação interativa (instConsecDegradations/legacyConsecDegradations,
-- variáveis locais zeradas a cada invocação) estruturalmente inatingível: o
-- loop só roda 1 vez por invocação, então o contador nunca passa de 1, e o
-- threshold de 3 degradações consecutivas nunca é alcançado — mesmo que a
-- MESMA instância degrade em 50 campanhas seguidas ao longo de dias.
--
-- Persiste o contador por instância (mesmo padrão já usado por
-- campaigns.consecutive_failures) — sobrevive entre invocações.

ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS interactive_consec_degradations integer NOT NULL DEFAULT 0;
