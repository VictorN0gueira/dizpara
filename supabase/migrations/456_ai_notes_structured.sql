-- Redesenho das Anotações da IA (docs/superpowers/specs/2026-09-02-ai-notes-redesign-design.md).
-- leads.ai_notes passa de texto plano (1 entrada por linha, sem estrutura)
-- pra jsonb (array de objetos) — permite pontos fortes/atenção/recomendação
-- e badge de sentimento no frontend, em vez de sempre "1 frase" genérica.

ALTER TABLE public.leads ADD COLUMN ai_notes_new jsonb;

-- Backfill: cada linha do texto antigo (appendAiNote já gravava 1 entrada por
-- linha, separadas por \n) vira uma entrada "legado" — preserva o histórico
-- em vez de descartar.
UPDATE public.leads
SET ai_notes_new = (
  SELECT jsonb_agg(
    jsonb_build_object(
      'data', to_char(COALESCE(updated_at, created_at), 'YYYY-MM-DD"T"HH24:MI:SSOF'),
      'origem', 'legado',
      'classificacao', NULL,
      'sentimento', NULL,
      'confianca', NULL,
      'pontos_fortes', '[]'::jsonb,
      'pontos_atencao', '[]'::jsonb,
      'recomendacao', NULL,
      'altera_pipeline', false,
      'texto_legado', line
    )
  )
  FROM unnest(string_to_array(leads.ai_notes, E'\n')) AS line
  WHERE btrim(line) <> ''
)
WHERE ai_notes IS NOT NULL AND btrim(ai_notes) <> '';

ALTER TABLE public.leads DROP COLUMN ai_notes;
ALTER TABLE public.leads RENAME COLUMN ai_notes_new TO ai_notes;

-- RPC usada por trigger-processor (migration 411, Fase 23.8) — agora opera
-- sobre jsonb em vez de concatenar texto, e passa a respeitar o mesmo teto
-- de 10 entradas que appendAiNote() (TS) já aplicava — a versão anterior
-- desta função nunca teve esse limite (achado durante o redesenho).
DROP FUNCTION IF EXISTS public.append_lead_ai_note_atomic(uuid, uuid, text);

CREATE OR REPLACE FUNCTION public.append_lead_ai_note_atomic(p_lead_id uuid, p_org_id uuid, p_entry jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ai_notes jsonb;
  v_len integer;
BEGIN
  UPDATE public.leads
     SET ai_notes = COALESCE(ai_notes, '[]'::jsonb) || jsonb_build_array(p_entry)
   WHERE id = p_lead_id AND org_id = p_org_id
  RETURNING ai_notes INTO v_ai_notes;

  v_len := jsonb_array_length(v_ai_notes);
  IF v_len > 10 THEN
    UPDATE public.leads
       SET ai_notes = (
         SELECT jsonb_agg(elem)
         FROM jsonb_array_elements(v_ai_notes) WITH ORDINALITY AS t(elem, ord)
         WHERE ord > v_len - 10
       )
     WHERE id = p_lead_id AND org_id = p_org_id
    RETURNING ai_notes INTO v_ai_notes;
  END IF;

  RETURN v_ai_notes;
END;
$$;

REVOKE ALL ON FUNCTION public.append_lead_ai_note_atomic(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.append_lead_ai_note_atomic(uuid, uuid, jsonb) TO service_role;
