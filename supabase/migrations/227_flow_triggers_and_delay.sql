-- ── Suporte a delay persistente + novos triggers de automação ───────────────
-- Migration idempotente: pode ser re-executada sem erro se partes já existirem.

-- Colunas de retomada para flows com delay > 25s
ALTER TABLE public.flow_automation_runs
  ADD COLUMN IF NOT EXISTS resume_at         TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resume_node_id    TEXT,
  ADD COLUMN IF NOT EXISTS resume_event_data JSONB;

-- Atualiza constraint de status para incluir 'pending'
ALTER TABLE public.flow_automation_runs
  DROP CONSTRAINT IF EXISTS flow_automation_runs_status_check;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'flow_automation_runs_status_check'
      AND conrelid = 'public.flow_automation_runs'::regclass
  ) THEN
    ALTER TABLE public.flow_automation_runs
      ADD CONSTRAINT flow_automation_runs_status_check
      CHECK (status IN ('running', 'success', 'error', 'skipped', 'pending'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_flow_runs_pending
  ON public.flow_automation_runs(resume_at)
  WHERE status = 'pending';

-- ── Trigger: tag_added ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fire_tag_added()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_url         TEXT;
  v_token       TEXT;
  v_added_tag   TEXT;
BEGIN
  IF current_role = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF OLD.tags IS NOT DISTINCT FROM NEW.tags THEN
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

  FOR v_added_tag IN
    SELECT unnest(NEW.tags)
    EXCEPT
    SELECT unnest(COALESCE(OLD.tags, '{}'))
  LOOP
    PERFORM net.http_post(
      url     := v_url || '/functions/v1/trigger-processor',
      body    := jsonb_build_object(
        'event',     'tag_added',
        'lead_id',   NEW.id::text,
        'org_id',    NEW.org_id::text,
        'added_tag', v_added_tag
      ),
      headers := jsonb_build_object(
        'Content-Type',     'application/json',
        'X-Internal-Token', v_token
      )
    );
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_leads_tag_added ON public.leads;

CREATE TRIGGER trg_leads_tag_added
  AFTER UPDATE ON public.leads
  FOR EACH ROW
  WHEN (OLD.tags IS DISTINCT FROM NEW.tags)
  EXECUTE FUNCTION public.fire_tag_added();

-- ── Trigger: lead_in_group ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fire_lead_in_group()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_url    TEXT;
  v_token  TEXT;
  v_org_id TEXT;
BEGIN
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

  SELECT org_id::text INTO v_org_id FROM public.leads WHERE id = NEW.lead_id LIMIT 1;

  IF v_org_id IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/trigger-processor',
    body    := jsonb_build_object(
      'event',    'lead_in_group',
      'lead_id',  NEW.lead_id::text,
      'org_id',   v_org_id,
      'group_id', NEW.group_id::text
    ),
    headers := jsonb_build_object(
      'Content-Type',     'application/json',
      'X-Internal-Token', v_token
    )
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_lead_in_group ON public.lead_group_members;

CREATE TRIGGER trg_lead_in_group
  AFTER INSERT ON public.lead_group_members
  FOR EACH ROW
  EXECUTE FUNCTION public.fire_lead_in_group();
