-- Migration 149: Hotfix — get_org_members email type mismatch
--
-- BUG: auth.users.email é varchar(255), mas o RETURNS TABLE declarava email text.
-- PostgreSQL rejeita sem cast explícito → PostgREST retornava HTTP 400.
--
-- FIX: adicionar ::text no SELECT (u.email::text).

CREATE OR REPLACE FUNCTION public.get_org_members(p_org_id uuid)
RETURNS TABLE (
  id         uuid,
  name       text,
  email      text,
  role       text,
  avatar_url text,
  created_at timestamptz
) LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF p_org_id IS DISTINCT FROM public.my_org_id() THEN
    RAISE EXCEPTION 'Acesso negado: você só pode consultar membros da sua organização'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.name,
    u.email::text,
    p.role,
    p.avatar_url,
    p.created_at
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  WHERE p.org_id = p_org_id
  ORDER BY
    CASE p.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
    p.name;
END;
$$;
