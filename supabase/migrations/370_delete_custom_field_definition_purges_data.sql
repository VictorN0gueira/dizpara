-- Ultimate Code Review — Fase 4.7 (MÉDIO): campo customizado deletado deixa
-- PII órfã e ressuscita.
--
-- Settings.tsx:246 (deleteField) só fazia
-- `DELETE FROM lead_custom_field_definitions WHERE id = ...` — os valores já
-- gravados em `leads.custom_fields` (jsonb, chave = campo.key) nunca eram
-- removidos. Um campo "CPF" apagado deixa o CPF de todo lead invisível na UI
-- (não há mais definição pra renderizar) mas persistindo no banco pra
-- sempre; e se alguém recriar um campo com a MESMA key (comum — nomes como
-- "cpf"/"observacao" se repetem), os valores antigos voltam a aparecer sem
-- aviso nenhum, associados ao campo novo.
--
-- Fix: RPC SECURITY DEFINER que apaga a definição E remove a chave de
-- `custom_fields` em todo lead da mesma org, atomicamente (uma transação —
-- não duas chamadas separadas do cliente, que podiam falhar no meio). Mesma
-- checagem de papel (owner/admin) já aplicada à tabela via RESTRICTIVE na
-- migration 367, replicada aqui porque SECURITY DEFINER bypassa RLS.

CREATE OR REPLACE FUNCTION public.delete_custom_field_definition(p_field_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id    UUID;
  v_key       TEXT;
  v_role      TEXT;
  v_leads_hit INTEGER;
BEGIN
  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();
  IF v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Apenas administradores podem excluir campos personalizados';
  END IF;

  SELECT org_id, key INTO v_org_id, v_key
    FROM public.lead_custom_field_definitions
    WHERE id = p_field_id AND org_id = public.my_org_id();

  IF v_org_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Campo não encontrado ou sem permissão');
  END IF;

  DELETE FROM public.lead_custom_field_definitions WHERE id = p_field_id;

  UPDATE public.leads
    SET custom_fields = custom_fields - v_key
    WHERE org_id = v_org_id
      AND custom_fields ? v_key;
  GET DIAGNOSTICS v_leads_hit = ROW_COUNT;

  RETURN jsonb_build_object('ok', true, 'leads_cleaned', v_leads_hit);
END;
$$;

REVOKE ALL ON FUNCTION public.delete_custom_field_definition(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_custom_field_definition(UUID) TO authenticated;
