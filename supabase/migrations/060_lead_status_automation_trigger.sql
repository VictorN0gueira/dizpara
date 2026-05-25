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

  PERFORM net.http_post(
    url     := 'https://ekexwfgkvimblauzuybn.supabase.co/functions/v1/trigger-processor',
    headers := '{"Content-Type":"application/json","Authorization":"Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVrZXh3ZmdrdmltYmxhdXp1eWJuIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc3ODkzMjQ0MSwiZXhwIjoyMDk0NTA4NDQxfQ.2TjYxjEuhc-KUX_ynbaYJPhViPWLezZx7Au4Fll7Gvk"}'::jsonb,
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
