-- Migration 478 — Fase 3 da mega-auditoria "de cabo a rabo" (2026-09-04):
-- fecha achados de RPC-grant no domínio de automações clássicas
-- (trigger-processor) achados por 3 agentes em paralelo.
--
-- ── 1) CRÍTICO: add/remove_lead_tag_atomic e append_lead_note/ai_note_atomic
--    abertas pra anon E authenticated ───────────────────────────────────────
--
-- As 4 funções (migrations 411/456) recebem p_org_id CRU, sem comparar com
-- my_org_id() do chamador, e usam "REVOKE ALL ... FROM PUBLIC" sem nomear
-- anon/authenticated — o mesmo padrão de no-op silencioso já documentado no
-- CLAUDE.md (ALTER DEFAULT PRIVILEGES concede EXECUTE direto pras roles, não
-- via o pseudo-role PUBLIC). Confirmado ao vivo: têm EXECUTE tanto pra anon
-- quanto authenticated. São usadas só por trigger-processor/flow-processor
-- via service_role — zero chamador em src/.
--
-- Cenário de exploração real: qualquer usuário autenticado de QUALQUER org
-- (descobrindo um par lead_id/org_id de outra org) pode plantar uma tag que
-- dispara as automações configuradas por aquela organização (tag_added →
-- ação em cascata no próprio trigger-processor), remover tags de controle,
-- ou injetar texto arbitrário em notes/ai_notes de um lead que não é seu.

REVOKE ALL ON FUNCTION public.add_lead_tag_atomic(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_lead_tag_atomic(uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.remove_lead_tag_atomic(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.remove_lead_tag_atomic(uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.append_lead_note_atomic(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.append_lead_note_atomic(uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.append_lead_ai_note_atomic(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.append_lead_ai_note_atomic(uuid, uuid, jsonb) TO service_role;

-- ── 2) MÉDIO: pode_contatar aberta pra authenticated sem filtro de org ─────
--
-- A migration 361 adicionou SECURITY DEFINER pra corrigir um bug real (RLS
-- fazia a função devolver NULL em vez de false pra lead fora de alcance),
-- mas isso teve um efeito colateral não percebido na época: ANTES, uma
-- consulta cross-org batia na RLS e devolvia NULL (sem vazar dado real);
-- DEPOIS, o SECURITY DEFINER bypassa a RLS e devolve um true/false real
-- sobre um lead de QUALQUER org. Confirmado que zero chamador em src/ usa
-- essa função com sessão de usuário — só Edge Functions via service_role
-- (send-whatsapp, send-email, trigger-processor, flow-processor). Fecha
-- revogando authenticated (nunca teve necessidade de negócio real).

REVOKE ALL ON FUNCTION public.pode_contatar(uuid, text) FROM authenticated;

-- ── 3) BAIXO (higiene): seed_default_triggers aberta pra anon ──────────────
--
-- Não é SECURITY DEFINER e nunca teve REVOKE/GRANT explícito — anon tem
-- EXECUTE por default privileges. Não é explorável hoje (RLS de
-- public.triggers bloqueia tanto o SELECT quanto o INSERT que a função faz
-- pra anon, que não tem my_org_id()), mas fecha por defesa em profundidade.

REVOKE ALL ON FUNCTION public.seed_default_triggers(uuid) FROM anon;

-- ── 4) MÉDIO: update_score sem atomicidade (lost update) ───────────────────
--
-- actionUpdateScore (trigger-processor/index.ts) lia lead_score em memória,
-- calculava em JS e escrevia — um gatilho agendado (sem lock por lead) e um
-- gatilho por evento atualizando o score do mesmo lead quase ao mesmo tempo
-- partiam de leituras independentes; o último UPDATE vencia, perdendo o
-- outro incremento. RPC atômica calcula e escreve no mesmo UPDATE.

CREATE OR REPLACE FUNCTION public.update_lead_score_atomic(
  p_lead_id uuid, p_org_id uuid, p_operation text, p_delta integer
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.leads
  SET lead_score = CASE p_operation
    WHEN 'set' THEN GREATEST(0, LEAST(100, p_delta))
    WHEN 'increment' THEN GREATEST(0, LEAST(100, COALESCE(lead_score, 50) + ABS(p_delta)))
    WHEN 'decrement' THEN GREATEST(0, LEAST(100, COALESCE(lead_score, 50) - ABS(p_delta)))
    ELSE lead_score
  END
  WHERE id = p_lead_id AND org_id = p_org_id;
$$;

REVOKE ALL ON FUNCTION public.update_lead_score_atomic(uuid, uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_lead_score_atomic(uuid, uuid, text, integer) TO service_role;
