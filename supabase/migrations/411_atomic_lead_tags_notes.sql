-- Ultimate Code Review — Fase 23.8.
--
-- trigger-processor e flow-processor liam lead.tags/lead.notes de um
-- snapshot em memória (buscado uma vez no início do processamento do
-- evento), calculavam o novo valor em JS, e escreviam de volta com um
-- UPDATE completo da coluna. fireEventAsync roda FORA do lock de dedup
-- (só trava em depth=0) — duas ações concorrentes no mesmo lead (ex.: dois
-- gatilhos de tag_added disparados quase juntos) partem do MESMO snapshot
-- e a segunda escrita sobrescreve a tag/nota que a primeira tinha acabado
-- de adicionar (perde a atualização, não corrompe — mas perde).
--
-- Fix: RPCs atômicas fazem o UPDATE ... SET tags = array_append(...) WHERE
-- NOT já-presente no MESMO statement — a trava de linha do Postgres torna
-- isto atômico mesmo sob concorrência real, sem precisar de lock explícito
-- no lado da aplicação. service_role-only (chamado só pelos motores via
-- SECURITY DEFINER com org_id explícito, não my_org_id() — não há sessão
-- de usuário nesse contexto).

CREATE OR REPLACE FUNCTION public.add_lead_tag_atomic(p_lead_id uuid, p_org_id uuid, p_tag text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tags text[];
  v_changed boolean := false;
BEGIN
  UPDATE public.leads
     SET tags = array_append(COALESCE(tags, '{}'), p_tag)
   WHERE id = p_lead_id AND org_id = p_org_id
     AND NOT (p_tag = ANY(COALESCE(tags, '{}')))
  RETURNING tags INTO v_tags;

  IF v_tags IS NOT NULL THEN
    v_changed := true;
  ELSE
    SELECT tags INTO v_tags FROM public.leads WHERE id = p_lead_id AND org_id = p_org_id;
  END IF;

  RETURN jsonb_build_object('tags', to_jsonb(COALESCE(v_tags, '{}'::text[])), 'changed', v_changed);
END;
$$;

REVOKE ALL ON FUNCTION public.add_lead_tag_atomic(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.add_lead_tag_atomic(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.remove_lead_tag_atomic(p_lead_id uuid, p_org_id uuid, p_tag text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tags text[];
  v_changed boolean := false;
BEGIN
  UPDATE public.leads
     SET tags = array_remove(COALESCE(tags, '{}'), p_tag)
   WHERE id = p_lead_id AND org_id = p_org_id
     AND p_tag = ANY(COALESCE(tags, '{}'))
  RETURNING tags INTO v_tags;

  IF v_tags IS NOT NULL THEN
    v_changed := true;
  ELSE
    SELECT tags INTO v_tags FROM public.leads WHERE id = p_lead_id AND org_id = p_org_id;
  END IF;

  RETURN jsonb_build_object('tags', to_jsonb(COALESCE(v_tags, '{}'::text[])), 'changed', v_changed);
END;
$$;

REVOKE ALL ON FUNCTION public.remove_lead_tag_atomic(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.remove_lead_tag_atomic(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.append_lead_note_atomic(p_lead_id uuid, p_org_id uuid, p_entry text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_notes text;
BEGIN
  UPDATE public.leads
     SET notes = CASE
       WHEN notes IS NULL OR btrim(notes) = '' THEN p_entry
       ELSE notes || E'\n' || p_entry
     END
   WHERE id = p_lead_id AND org_id = p_org_id
  RETURNING notes INTO v_notes;

  RETURN v_notes;
END;
$$;

REVOKE ALL ON FUNCTION public.append_lead_note_atomic(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.append_lead_note_atomic(uuid, uuid, text) TO service_role;

-- Mesmo padrão, coluna ai_notes (usada por actionAiQualifyLead — descarte e
-- qualificação automática por IA concatenam nota igual a actionAddNote, com
-- a mesma race).
CREATE OR REPLACE FUNCTION public.append_lead_ai_note_atomic(p_lead_id uuid, p_org_id uuid, p_entry text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ai_notes text;
BEGIN
  UPDATE public.leads
     SET ai_notes = CASE
       WHEN ai_notes IS NULL OR btrim(ai_notes) = '' THEN p_entry
       ELSE ai_notes || E'\n' || p_entry
     END
   WHERE id = p_lead_id AND org_id = p_org_id
  RETURNING ai_notes INTO v_ai_notes;

  RETURN v_ai_notes;
END;
$$;

REVOKE ALL ON FUNCTION public.append_lead_ai_note_atomic(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.append_lead_ai_note_atomic(uuid, uuid, text) TO service_role;
