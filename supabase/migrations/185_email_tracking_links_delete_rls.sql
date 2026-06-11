-- Migration 185: Corrigir CASCADE DELETE em email_tracking_links
--
-- Bug: migration 084 dropou a policy "service_all" (FOR ALL) de
-- email_tracking_links assumindo que apenas edge functions (service_role)
-- deletariam registros. Mas o DELETE de uma campanha é feito pelo usuário
-- autenticado (anon key + JWT), e o cascade para email_tracking_links
-- roda no mesmo contexto — com role=authenticated, sujeito a RLS.
--
-- Sem nenhuma policy FOR DELETE para authenticated, Postgres nega → 403.
--
-- Fix: adicionar policy DELETE para admin/owner.
-- email_tracking_links tem org_id próprio — não há problema de visibilidade
-- como em campaign_recipients (migration 184).

DROP POLICY IF EXISTS "tracking_delete_admin" ON public.email_tracking_links;

CREATE POLICY "tracking_delete_admin" ON public.email_tracking_links
  FOR DELETE TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
  );
