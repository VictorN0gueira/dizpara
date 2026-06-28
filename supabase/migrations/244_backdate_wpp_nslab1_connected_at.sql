-- ═══════════════════════════════════════════════════════════════════════════
-- Exceção manual: retroage connected_at da instância wpp-nslab-1
--
-- O warmup_day é calculado via: (now() - connected_at) / 86400 + 1
-- Cronograma: dia 11+ → limite 1000 msg/dia (totalmente aquecido)
-- Esta instância foi conectada hoje (dia 1 → limite 15 msg/dia).
-- Retroagir connected_at para 11 dias atrás simula aquecimento completo
-- e remove o aviso "Reconectado recentemente (<2h)".
-- ═══════════════════════════════════════════════════════════════════════════

UPDATE public.whatsapp_instances
SET connected_at = now() - INTERVAL '11 days'
WHERE instance_name = 'wpp-nslab-1';
