-- Fase 9 da auditoria completa (2026-07-30, continuação): resumeDelayedRun
-- buscava flow_automations.nodes/edges FRESCOS (versão atual do fluxo) ao
-- retomar de um delay, em vez da versão vigente no momento em que o delay foi
-- agendado. Editar o fluxo (remover o nó de destino, mudar edges) enquanto uma
-- run está 'pending' podia fazer o resume não executar nada — resume_node_id
-- deixa de existir no grafo atual — sem nenhum log explicando o motivo.
--
-- Colunas nullable: runs 'pending' já existentes (criadas antes desta
-- migration) continuam sem snapshot — resumeDelayedRun cai pro fallback
-- (flow.nodes/edges atuais, comportamento antigo) só pra essas.

ALTER TABLE public.flow_automation_runs
  ADD COLUMN IF NOT EXISTS nodes_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS edges_snapshot jsonb;
