-- Ultimate Code Review — Fase 2.7 (ALTO): membro comum contorna o gate
-- anti-SSRF do MCP.
--
-- `mcp_servers_isolation` (migration 257) é `FOR ALL USING/WITH CHECK
-- (org_id = my_org_id())` — sem checagem de papel. A validação real
-- (isPublicHttpUrl, bloqueando 169.254.169.254/localhost/rede privada)
-- só existe em save-mcp-server/index.ts, um Edge Function que exige
-- owner/admin. Como a RLS não reforça essa exigência, qualquer MEMBRO da
-- org pode fazer `PATCH /rest/v1/mcp_servers?id=eq.<id> {"url":
-- "http://169.254.169.254/..."}` direto via PostgREST, contornando o
-- gate por completo — e mcp-discover-tools (achado companheiro,
-- corrigido junto) lê essa URL do banco sem revalidar.
--
-- Fix: separa a policy por comando — SELECT continua liberado pra todo
-- membro da org (precisa ver quais servidores existem pra usar em fluxos),
-- INSERT/UPDATE/DELETE ficam restritos a owner/admin.

DROP POLICY IF EXISTS "mcp_servers_isolation" ON public.mcp_servers;

CREATE POLICY "mcp_servers_select" ON public.mcp_servers
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id());

CREATE POLICY "mcp_servers_write" ON public.mcp_servers
  FOR INSERT TO authenticated
  WITH CHECK (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'));

CREATE POLICY "mcp_servers_update" ON public.mcp_servers
  FOR UPDATE TO authenticated
  USING (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'))
  WITH CHECK (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'));

CREATE POLICY "mcp_servers_delete" ON public.mcp_servers
  FOR DELETE TO authenticated
  USING (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'));
