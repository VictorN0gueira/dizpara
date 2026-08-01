-- Ultimate Code Review — Fase 25.4 (MÉDIO).
--
-- loadAiHistory ordena por created_at DESC sem desempate. saveAiHistory
-- insere a dupla user+assistant NUM ÚNICO INSERT — no Postgres, now()
-- retorna a hora de início da TRANSAÇÃO, então as duas linhas da mesma
-- dupla sempre têm o MESMO created_at. Empate garantido, e a ordem de
-- retorno entre linhas com created_at igual não é determinística — os
-- papéis podem inverter (assistant antes de user) e a Anthropic/Gemini
-- devolvem 400 "roles must alternate", fazendo o nó falhar parecendo erro
-- do provider.
--
-- Fix: coluna bigserial (estritamente monotônica, diferente de uuid v4)
-- como critério de desempate — cada INSERT recebe valores sequenciais na
-- ordem em que as linhas aparecem no array, preservando user-antes-de-
-- assistant sempre.

ALTER TABLE public.ai_agent_messages ADD COLUMN IF NOT EXISTS seq bigserial;

DROP INDEX IF EXISTS idx_ai_agent_messages_history;
CREATE INDEX IF NOT EXISTS idx_ai_agent_messages_history
  ON public.ai_agent_messages(org_id, flow_id, node_id, lead_id, created_at DESC, seq DESC);
