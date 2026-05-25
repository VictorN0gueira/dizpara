-- Migration 061: Fix — trigger fire_lead_status_changed com handler de exceção
-- Problema: se net.http_post falhar (permissão, timeout de fila, etc.), a exceção
-- propagava para cima e revertia o UPDATE do lead, causando "Erro ao mover lead"
-- no frontend mesmo quando a mudança de status deveria ter ocorrido normalmente.
--
-- Fix: bloco BEGIN...EXCEPTION dentro do trigger — o UPDATE sempre sucede.
-- A falha do pg_net é logada como WARNING e ignorada.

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

  -- Chama trigger-processor via pg_net de forma assíncrona.
  -- Envolvido em exception handler para que falhas do pg_net nunca
  -- revertam o UPDATE do lead.
  BEGIN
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
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'fire_lead_status_changed: net.http_post falhou (lead %, status % → %): %',
      NEW.id, OLD.status, NEW.status, SQLERRM;
  END;

  RETURN NEW;
END;
$$;
