-- Achado 30.4 (Ultimate Code Review, MÉDIO): run-whatsapp-groups-sync fazia
-- SELECT ... LIMIT 100 SEM ORDER BY — o comentário do próprio arquivo
-- afirma "a próxima execução pega o restante", mas sem ORDER BY o Postgres
-- não garante repetibilidade nem rotação: acima de MAX_INSTANCES_PER_RUN,
-- as instâncias excedentes podem nunca ser sincronizadas (o plano de query
-- pode devolver o mesmo primeiro lote todo dia). Diferente do Radar
-- (run-radar-scans), que usa cursor real via `next_scan_at ASC`.
--
-- Fix: nova coluna `groups_synced_at`, atualizada a cada sync bem-sucedido.
-- Ordenar por ela ASC (NULLS FIRST) prioriza quem nunca sincronizou ou
-- sincronizou há mais tempo — rotação real e garantida ao longo dos dias.

ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS groups_synced_at timestamptz;
