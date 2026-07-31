-- ─────────────────────────────────────────────────────────────────────────────
-- 380: fire_lead_created/fire_lead_status_changed/fire_tag_added/fire_lead_in_group
--      — combina as 2 consultas ao Vault em 1 só
--
-- PROBLEMA (Ultimate Code Review, achado 7.6 — ALTO):
--   As 4 funções fazem, POR LINHA, 2 SELECTs separados em
--   vault.decrypted_secrets (cada um envolve descriptografia pgsodium) antes
--   de disparar o net.http_post. Um import de 5.000 leads via
--   fire_lead_created = 10.000 descriptografias de vault na mesma transação
--   de INSERT — puro overhead síncrono bloqueando o INSERT, sem nenhum
--   benefício (os dois secrets nunca mudam entre linhas do mesmo statement).
--
--   O net.http_post em si é assíncrono (pg_net só enfileira, não bloqueia) —
--   o custo síncrono real dentro da transação é a descriptografia de vault.
--   Reduzir de 2 pra 1 SELECT por linha corta essa parte pela metade sem
--   mudar a arquitetura FOR EACH ROW (mudar pra statement-level + transition
--   table é uma reestruturação maior, fora do escopo deste fix pontual — a
--   causa raiz de "N chamadas de webhook por import em massa" é tratada à
--   parte no achado 23.1, sobre skip_bulk_import).
--
-- FIX: uma única query com FILTER agregando os dois secrets, em vez de duas
--   queries separadas. Nenhuma outra linha de lógica muda.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fire_lead_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url   TEXT;
  v_token TEXT;
BEGIN
  IF current_setting('role', true) = 'service_role' THEN
    RETURN NEW;
  END IF;

  SELECT
    MAX(decrypted_secret) FILTER (WHERE name = 'storage_supabase_url'),
    MAX(decrypted_secret) FILTER (WHERE name = 'internal_function_token')
  INTO v_url, v_token
  FROM vault.decrypted_secrets
  WHERE name IN ('storage_supabase_url', 'internal_function_token');

  IF v_url IS NULL THEN
    v_url := current_setting('app.supabase_url', true);
  END IF;

  IF v_token IS NULL OR v_url IS NULL THEN
    RETURN NEW;
  END IF;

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

CREATE OR REPLACE FUNCTION public.fire_lead_status_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url   TEXT;
  v_token TEXT;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  IF current_setting('role', true) = 'service_role' THEN
    RETURN NEW;
  END IF;

  SELECT
    MAX(decrypted_secret) FILTER (WHERE name = 'storage_supabase_url'),
    MAX(decrypted_secret) FILTER (WHERE name = 'internal_function_token')
  INTO v_url, v_token
  FROM vault.decrypted_secrets
  WHERE name IN ('storage_supabase_url', 'internal_function_token');

  IF v_url IS NULL THEN
    v_url := current_setting('app.supabase_url', true);
  END IF;

  IF v_token IS NULL OR v_url IS NULL THEN
    RETURN NEW;
  END IF;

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

CREATE OR REPLACE FUNCTION public.fire_tag_added()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url         TEXT;
  v_token       TEXT;
  v_added_tag   TEXT;
BEGIN
  IF current_setting('role', true) = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF OLD.tags IS NOT DISTINCT FROM NEW.tags THEN
    RETURN NEW;
  END IF;

  SELECT
    MAX(decrypted_secret) FILTER (WHERE name = 'storage_supabase_url'),
    MAX(decrypted_secret) FILTER (WHERE name = 'internal_function_token')
  INTO v_url, v_token
  FROM vault.decrypted_secrets
  WHERE name IN ('storage_supabase_url', 'internal_function_token');

  IF v_url IS NULL THEN
    v_url := current_setting('app.supabase_url', true);
  END IF;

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

CREATE OR REPLACE FUNCTION public.fire_lead_in_group()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url    TEXT;
  v_token  TEXT;
  v_org_id TEXT;
BEGIN
  IF current_setting('role', true) = 'service_role' THEN
    RETURN NEW;
  END IF;

  SELECT
    MAX(decrypted_secret) FILTER (WHERE name = 'storage_supabase_url'),
    MAX(decrypted_secret) FILTER (WHERE name = 'internal_function_token')
  INTO v_url, v_token
  FROM vault.decrypted_secrets
  WHERE name IN ('storage_supabase_url', 'internal_function_token');

  IF v_url IS NULL THEN
    v_url := current_setting('app.supabase_url', true);
  END IF;

  IF v_token IS NULL OR v_url IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT org_id::text INTO v_org_id FROM public.lead_groups WHERE id = NEW.group_id;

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
