-- supabase/migrations/170_org_activity_log.sql

-- ─── Tabela ──────────────────────────────────────────────────────────────────
CREATE TABLE public.org_activity_log (
  id          uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  org_id      uuid        NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  actor_id    uuid        REFERENCES public.profiles(id) ON DELETE SET NULL,
  event_type  text        NOT NULL,
  entity_name text,
  metadata    jsonb       NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_org_activity_log_org_created
  ON public.org_activity_log (org_id, created_at DESC);
CREATE INDEX idx_org_activity_log_org_type
  ON public.org_activity_log (org_id, event_type);
CREATE INDEX idx_org_activity_log_org_actor
  ON public.org_activity_log (org_id, actor_id)
  WHERE actor_id IS NOT NULL;

-- ─── RLS ─────────────────────────────────────────────────────────────────────
ALTER TABLE public.org_activity_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "org_activity_log_select_admin"
  ON public.org_activity_log
  FOR SELECT TO authenticated
  USING (
    org_id = my_org_id()
    AND EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND org_id = public.org_activity_log.org_id
        AND role IN ('owner', 'admin')
    )
  );
-- Sem policy de INSERT/UPDATE/DELETE: apenas service_role pode escrever

-- ─── RPC de escrita: apenas service_role ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.log_org_event(
  p_org_id      uuid,
  p_actor_id    uuid,
  p_event_type  text,
  p_entity_name text        DEFAULT NULL,
  p_metadata    jsonb       DEFAULT '{}'
) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
AS $$
BEGIN
  INSERT INTO public.org_activity_log (org_id, actor_id, event_type, entity_name, metadata)
  VALUES (p_org_id, p_actor_id, p_event_type, p_entity_name, COALESCE(p_metadata, '{}'));
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[log_org_event] falhou (event_type=%): %', p_event_type, SQLERRM;
END;
$$;
REVOKE ALL ON FUNCTION public.log_org_event(uuid, uuid, text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.log_org_event(uuid, uuid, text, text, jsonb) FROM authenticated;
REVOKE ALL ON FUNCTION public.log_org_event(uuid, uuid, text, text, jsonb) FROM anon;
-- service_role já tem acesso por padrão

-- ─── RPC de leitura: authenticated owner/admin ───────────────────────────────
-- NOTA: O RETURNS TABLE usa log_id (não id) para evitar ambiguidade de coluna no
-- PL/pgSQL com PostgreSQL 17 (pg error 42702: column reference "id" is ambiguous).
DROP FUNCTION IF EXISTS public.get_org_activity_log(int,int,text,uuid,timestamptz,timestamptz);
CREATE OR REPLACE FUNCTION public.get_org_activity_log(
  p_limit       int         DEFAULT 50,
  p_offset      int         DEFAULT 0,
  p_event_type  text        DEFAULT NULL,
  p_actor_id    uuid        DEFAULT NULL,
  p_from        timestamptz DEFAULT NULL,
  p_to          timestamptz DEFAULT NULL
) RETURNS TABLE (
  log_id       uuid,
  event_type   text,
  entity_name  text,
  metadata     jsonb,
  created_at   timestamptz,
  actor_id     uuid,
  actor_name   text,
  actor_role   text,
  total_count  bigint
)
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public
AS $$
DECLARE
  v_org_id uuid;
  v_role   text;
BEGIN
  v_org_id := my_org_id();
  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();

  IF v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Acesso negado: apenas administradores podem ver o histórico';
  END IF;

  RETURN QUERY
  SELECT
    l.id        AS log_id,
    l.event_type,
    l.entity_name,
    l.metadata,
    l.created_at,
    l.actor_id,
    p.name      AS actor_name,
    p.role      AS actor_role,
    COUNT(*) OVER ()::bigint AS total_count
  FROM public.org_activity_log l
  LEFT JOIN public.profiles p ON p.id = l.actor_id
  WHERE l.org_id = v_org_id
    AND (p_event_type IS NULL OR l.event_type = p_event_type)
    AND (
      p_actor_id IS NULL
      OR (p_actor_id = '00000000-0000-0000-0000-000000000000'::uuid AND l.actor_id IS NULL)
      OR l.actor_id = p_actor_id
    )
    AND (p_from IS NULL OR l.created_at >= p_from)
    AND (p_to   IS NULL OR l.created_at <= p_to)
  ORDER BY l.created_at DESC
  LIMIT  LEAST(p_limit, 100)
  OFFSET p_offset;
END;
$$;
REVOKE ALL ON FUNCTION public.get_org_activity_log(int,int,text,uuid,timestamptz,timestamptz)
  FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_org_activity_log(int,int,text,uuid,timestamptz,timestamptz)
  TO authenticated;

-- ─── Cron: limpeza de 90 dias ─────────────────────────────────────────────────
DO $$
BEGIN
  PERFORM cron.unschedule('dizpara-activity-log-cleanup');
EXCEPTION WHEN OTHERS THEN NULL;
END;
$$;

SELECT cron.schedule(
  'dizpara-activity-log-cleanup',
  '0 3 * * *',
  $cron$ DELETE FROM public.org_activity_log WHERE created_at < NOW() - INTERVAL '90 days'; $cron$
);
