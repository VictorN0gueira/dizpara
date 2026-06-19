-- Dispara o trigger-processor quando um lead é inserido, para que os Fluxos PLUS
-- com trigger_type = 'trigger_lead_created' sejam executados automaticamente.
-- net.http_post signature: (url text, body jsonb, params jsonb, headers jsonb, timeout_ms integer)

CREATE OR REPLACE FUNCTION public.fire_lead_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_url   TEXT;
  v_token TEXT;
BEGIN
  -- Proteção anti-loop: chamadas do service_role (ex: flow-processor atualizando leads) não disparam.
  IF current_role = 'service_role' THEN
    RETURN NEW;
  END IF;

  -- URL base do Supabase (ex: https://ekexwfgkvimblauzuybn.supabase.co)
  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  IF v_url IS NULL THEN
    v_url := current_setting('app.supabase_url', true);
  END IF;

  -- Token interno para autenticar a chamada ao trigger-processor
  SELECT decrypted_secret INTO v_token
    FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  -- Sem token ou URL configurados: não dispara (fail-safe).
  IF v_token IS NULL OR v_url IS NULL THEN
    RETURN NEW;
  END IF;

  -- net.http_post(url, body jsonb, params jsonb, headers jsonb, timeout_ms)
  PERFORM net.http_post(
    url     := v_url || '/functions/v1/trigger-processor',
    body    := jsonb_build_object(
      'event',   'lead_created',
      'lead_id', NEW.id::text,
      'org_id',  NEW.org_id::text,
      'source',  COALESCE(NEW.source, 'manual')
    ),
    headers := jsonb_build_object(
      'Content-Type',     'application/json',
      'X-Internal-Token', v_token
    )
  );

  RETURN NEW;
END;
$$;

-- Remove trigger antigo caso exista (idempotente)
DROP TRIGGER IF EXISTS trg_lead_created_flow ON public.leads;

CREATE TRIGGER trg_lead_created_flow
  AFTER INSERT ON public.leads
  FOR EACH ROW
  EXECUTE FUNCTION public.fire_lead_created();

-- Corrige fire_lead_status_changed que tinha o mesmo bug de tipo (body era text)
CREATE OR REPLACE FUNCTION public.fire_lead_status_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_url   TEXT;
  v_token TEXT;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  -- Loop protection: update do trigger-processor usa service_role.
  IF current_role = 'service_role' THEN
    RETURN NEW;
  END IF;

  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  IF v_url IS NULL THEN
    v_url := current_setting('app.supabase_url', true);
  END IF;

  SELECT decrypted_secret INTO v_token
    FROM vault.decrypted_secrets WHERE name = 'internal_function_token' LIMIT 1;

  IF v_token IS NULL OR v_url IS NULL THEN
    RETURN NEW;
  END IF;

  -- body é jsonb (sem ::text)
  PERFORM net.http_post(
    url     := v_url || '/functions/v1/trigger-processor',
    body    := jsonb_build_object(
      'event',      'lead_status_changed',
      'lead_id',    NEW.id::text,
      'org_id',     NEW.org_id::text,
      'old_status', OLD.status,
      'new_status', NEW.status
    ),
    headers := jsonb_build_object(
      'Content-Type',     'application/json',
      'X-Internal-Token', v_token
    )
  );

  RETURN NEW;
END;
$$;
