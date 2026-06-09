-- Migration 168: RPC get_my_org_context — elimina waterfall do OrgContext
--
-- Problema: OrgContext fazia 2 round trips sequenciais:
--   1) SELECT profiles WHERE id = auth.uid()
--   2) SELECT organizations + subscriptions WHERE org_id = profile.org_id   ← bloqueado pelo 1
-- Custo: 300-500ms de latência extra em todo carregamento inicial de página.
--
-- Solução: JOIN único no banco retorna os três objetos em uma chamada.
-- Resultado: 2 round trips → 1, elimina o waterfall completo.

CREATE OR REPLACE FUNCTION public.get_my_org_context()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'profile',      to_jsonb(p),
    'org',          CASE WHEN o.id IS NOT NULL THEN to_jsonb(o) ELSE NULL END,
    'subscription', CASE WHEN s.org_id IS NOT NULL THEN to_jsonb(s) ELSE NULL END
  )
  FROM public.profiles p
  LEFT JOIN public.organizations o ON o.id = p.org_id
  LEFT JOIN public.subscriptions s ON s.org_id = p.org_id
  WHERE p.id = auth.uid();
$$;

REVOKE ALL ON FUNCTION public.get_my_org_context() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_my_org_context() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_my_org_context() TO authenticated;
