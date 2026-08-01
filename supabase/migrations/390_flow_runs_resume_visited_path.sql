-- ─────────────────────────────────────────────────────────────────────────────
-- 390: flow_automation_runs.resume_visited_path (achado 10.1 — CRÍTICO)
--
-- PROBLEMA: resumeDelayedRun (flow-processor/index.ts) reiniciava o Set de
-- nós visitados só com o próprio nó de delay que acabou de acordar — o
-- histórico de nós percorridos ANTES desse delay nunca era persistido. Um
-- fluxo com um ciclo entre dois nós de delay (A → Delay1 → B → Delay2 → A)
-- nunca via "A" como já visitado na segunda volta, então voltava a executar
-- A → Delay1 → B → Delay2 → A pra sempre, entre invocações — cada volta
-- disparando ações reais (WhatsApp, chamada de IA paga).
--
-- FIX: nova coluna guarda o caminho completo já percorrido no momento em que
-- cada delay é agendado; resumeDelayedRun restaura esse Set em vez de
-- recomeçar quase vazio. Aditivo/retrocompatível — runs 'pending' já
-- existentes (sem essa coluna preenchida) caem no comportamento antigo.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.flow_automation_runs
  ADD COLUMN IF NOT EXISTS resume_visited_path jsonb;
