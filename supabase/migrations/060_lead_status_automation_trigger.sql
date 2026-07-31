-- Migration 060: Dispara automações lead_status_changed via pg_net
-- Problema: mudanças de status feitas pelo frontend (drag Kanban, edição de lead)
-- nunca chamavam o trigger-processor, logo nenhuma automação lead_status_changed disparava.
--
-- Solução: trigger AFTER UPDATE de status que faz HTTP async (pg_net) ao trigger-processor.
-- Loop protection: verifica current_role — quando a mudança vem do trigger-processor
-- (service_role), o trigger pula. Quando vem do frontend (authenticated), dispara a automação.

CREATE OR REPLACE FUNCTION public.fire_lead_status_changed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Só processa quando o status realmente mudou
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  -- Loop protection: update do trigger-processor usa service_role.
  -- Frontend usa authenticated. Só dispara para mudanças do frontend.
  IF current_role = 'service_role' THEN
    RETURN NEW;
  END IF;

  -- Ultimate Code Review Fase 0.1 (CRÍTICO): esta migration já rodou em produção
  -- e este arquivo NUNCA é reaplicado no banco atual — editá-lo aqui não muda
  -- nada em produção (a migration 190, que roda depois, já substitui esta
  -- função por uma versão sem segredo hardcoded). A edição existe só para
  -- sanear a ÁRVORE do git: o valor original aqui era uma service_role JWT
  -- (bypassa toda RLS) em texto puro. Como um `supabase db reset`/staging novo
  -- reexecuta os arquivos NA ORDEM, sem este saneamento a JWT vazada ficava
  -- transientemente ativa num trigger real entre esta migration e a 190. A
  -- rotação da key em si é ação manual fora do git (painel Supabase — ver
  -- bloco final da migration 190).
  PERFORM net.http_post(
    url     := 'https://ekexwfgkvimblauzuybn.supabase.co/functions/v1/trigger-processor',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body    := jsonb_build_object(
      'event',      'lead_status_changed',
      'lead_id',    NEW.id::text,
      'org_id',     NEW.org_id::text,
      'old_status', OLD.status,
      'new_status', NEW.status
    )::text
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_lead_status_changed_automation ON public.leads;

CREATE TRIGGER trg_lead_status_changed_automation
  AFTER UPDATE OF status ON public.leads
  FOR EACH ROW
  EXECUTE FUNCTION public.fire_lead_status_changed();
