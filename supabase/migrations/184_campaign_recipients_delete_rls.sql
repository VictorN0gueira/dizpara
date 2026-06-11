-- Migration 184: Corrigir cascade DELETE em campaign_recipients
--
-- Bug: DELETE de uma campanha retorna 403 porque a policy recipients_isolation
-- é FOR ALL e usa EXISTS(SELECT 1 FROM campaigns WHERE id=campaign_id ...).
--
-- No Postgres, quando uma linha é deletada, ela NÃO é mais visível dentro
-- da mesma transação. O cascade DELETE em campaign_recipients ocorre após
-- a linha da campaigns ser marcada como deletada → o EXISTS retorna false
-- → RLS nega o DELETE nos recipients → a transação inteira falha com 403.
--
-- Fix: separar a policy FOR ALL em políticas por operação.
-- DELETE recebe policy própria que não faz JOIN na campaigns.

-- ─── DROP das policies existentes ────────────────────────────────────────────
DROP POLICY IF EXISTS "recipients_isolation"    ON public.campaign_recipients;
DROP POLICY IF EXISTS "recipients_insert_org"   ON public.campaign_recipients;
DROP POLICY IF EXISTS "recipients_update_org"   ON public.campaign_recipients;
DROP POLICY IF EXISTS "recipients_delete_admin" ON public.campaign_recipients;

-- ─── SELECT ──────────────────────────────────────────────────────────────────
-- Todos os membros da org podem ler destinatários das campanhas da org
CREATE POLICY "recipients_isolation" ON public.campaign_recipients
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.campaigns c
      WHERE c.id = campaign_id AND c.org_id = public.my_org_id()
    )
  );

-- ─── INSERT ──────────────────────────────────────────────────────────────────
-- Edge functions usam service_role (bypassa RLS), mas garantimos integridade
-- para chamadas diretas via JWT
CREATE POLICY "recipients_insert_org" ON public.campaign_recipients
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.campaigns c
      WHERE c.id = campaign_id AND c.org_id = public.my_org_id()
    )
  );

-- ─── UPDATE ──────────────────────────────────────────────────────────────────
-- Edge functions usam service_role; policy cobre chamadas diretas
CREATE POLICY "recipients_update_org" ON public.campaign_recipients
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.campaigns c
      WHERE c.id = campaign_id AND c.org_id = public.my_org_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.campaigns c
      WHERE c.id = campaign_id AND c.org_id = public.my_org_id()
    )
  );

-- ─── DELETE ──────────────────────────────────────────────────────────────────
-- Permite owner/admin deletar recipients sem depender da campaigns existir.
-- Necessário porque o cascade DELETE da campaigns ocorre na mesma transação
-- em que a campanha é deletada — a linha da campanha não é mais visível
-- naquele ponto, então o EXISTS retornaria false e bloquearia o cascade.
CREATE POLICY "recipients_delete_admin" ON public.campaign_recipients
  FOR DELETE TO authenticated
  USING (public.my_org_role() IN ('owner', 'admin'));
