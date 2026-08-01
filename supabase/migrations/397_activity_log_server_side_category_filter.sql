-- Fase 13 da auditoria completa (2026-08-01), achado 13.9 (ALTO):
-- get_org_activity_log (migration 170) sempre chamava com p_event_type: null
-- e o filtro de categoria da UI (ActivityLogSection.tsx) filtrava só as 20
-- linhas já paginadas, no cliente. O `total_count`/paginação seguiam
-- refletindo a contagem SEM filtro. Owner que filtra por "Equipe" numa
-- página sem nenhum evento member_* vê "Nenhuma atividade" mesmo havendo
-- centenas de eventos desse tipo em páginas seguintes — falso-negativo numa
-- trilha de auditoria.
--
-- Fix: filtro de categoria vira parâmetro real do RPC (array de prefixos,
-- mesma semântica de matchesCategory: startsWith), aplicado no WHERE antes
-- do LIMIT/OFFSET/COUNT(*) OVER() — paginação e contagem agora refletem o
-- filtro de verdade.

DROP FUNCTION IF EXISTS public.get_org_activity_log(int,int,text,uuid,timestamptz,timestamptz);

CREATE FUNCTION public.get_org_activity_log(
  p_limit               int,
  p_offset              int,
  p_event_type_prefixes text[]      DEFAULT NULL,
  p_actor_id            uuid        DEFAULT NULL,
  p_from                timestamptz DEFAULT NULL,
  p_to                  timestamptz DEFAULT NULL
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
    AND (
      p_event_type_prefixes IS NULL
      OR EXISTS (
        SELECT 1 FROM unnest(p_event_type_prefixes) AS prefix
        WHERE l.event_type LIKE prefix || '%'
      )
    )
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
REVOKE ALL ON FUNCTION public.get_org_activity_log(int,int,text[],uuid,timestamptz,timestamptz)
  FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_org_activity_log(int,int,text[],uuid,timestamptz,timestamptz)
  TO authenticated;
