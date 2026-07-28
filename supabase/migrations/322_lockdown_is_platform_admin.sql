-- ═══════════════════════════════════════════════════════════════════════════════
-- Fase 7.9 da auditoria completa (2026-07-28): is_platform_admin(uid uuid
-- default auth.uid()) aceitava um uid controlado pelo CHAMADOR — qualquer
-- authenticated podia testar rpc('is_platform_admin', {uid: '<qualquer>'})
-- e enumerar quem é platform admin, já que a função nunca forçava auth.uid().
--
-- Confirmado por grep em todo o repo: NENHUM call-site real (RLS policies em
-- 025/038, _shared/admin-auth.ts, usePlatformAdmin.ts) passa um uid explícito
-- — todos usam o default. CREATE OR REPLACE mantendo a MESMA assinatura
-- (não DROP) pra não arriscar dependência de policy — só o corpo muda pra
-- ignorar o parâmetro recebido e sempre resolver via auth.uid().
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.is_platform_admin(uid uuid default auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS(
    SELECT 1 FROM public.platform_admins
    WHERE user_id = auth.uid()
  )
$$;

REVOKE ALL ON FUNCTION public.is_platform_admin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_platform_admin(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
