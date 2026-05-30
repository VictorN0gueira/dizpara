-- Lock atômico para prevenir execução paralela de trigger-processor no mesmo lead.
-- Problema: múltiplas mensagens chegando em <100ms disparam N invocações simultâneas
-- do trigger-processor para o mesmo lead, causando ações duplicadas e custo de IA 2x.

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS processing_at TIMESTAMPTZ DEFAULT NULL;

CREATE INDEX IF NOT EXISTS leads_processing_idx
  ON public.leads(org_id, processing_at)
  WHERE processing_at IS NOT NULL;

-- RPC atômica: tenta adquirir lock no lead.
-- Retorna TRUE se adquiriu, FALSE se outro processo já está rodando.
CREATE OR REPLACE FUNCTION public.acquire_lead_processing_lock(
  p_lead_id   UUID,
  p_org_id    UUID,
  p_expires_at TIMESTAMPTZ
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_acquired BOOLEAN;
BEGIN
  UPDATE public.leads
     SET processing_at = p_expires_at
   WHERE id = p_lead_id
     AND org_id = p_org_id
     AND (processing_at IS NULL OR processing_at < NOW())
  RETURNING TRUE INTO v_acquired;
  RETURN COALESCE(v_acquired, FALSE);
END;
$$;

-- RPC para liberar o lock ao final do processamento
CREATE OR REPLACE FUNCTION public.release_lead_processing_lock(p_lead_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.leads SET processing_at = NULL WHERE id = p_lead_id;
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_lead_processing_lock(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_lead_processing_lock(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.acquire_lead_processing_lock(UUID, UUID, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_lead_processing_lock(UUID) TO service_role;
