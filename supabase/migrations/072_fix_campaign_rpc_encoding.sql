-- Migration 072: Reescreve resume_campaign com encoding correto
-- Problema: migration 041 foi aplicada com encoding incorreto, corrompendo
-- os caracteres especiais (ã, á) nas mensagens de RAISE EXCEPTION.
-- Resultado: toast mostra "n▒o est▒ pausada" em vez de "não está pausada".

CREATE OR REPLACE FUNCTION public.resume_campaign(p_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text;
  v_org_id uuid;
BEGIN
  v_org_id := public.my_org_id();

  SELECT status INTO v_status
  FROM public.campaigns
  WHERE id = p_id AND org_id = v_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campanha nao encontrada';
  END IF;

  IF v_status != 'pausada' THEN
    RAISE EXCEPTION 'Campanha nao esta pausada (status atual: %)', v_status;
  END IF;

  UPDATE public.campaigns
  SET status = 'enviando',
      pause_reason = NULL,
      updated_at = now()
  WHERE id = p_id AND org_id = v_org_id;

  RETURN 'ok';
END;
$$;
