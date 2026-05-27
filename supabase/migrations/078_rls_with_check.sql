-- Migration 078: Adiciona WITH CHECK nas policies RLS que estavam sem ela.
--
-- Sem WITH CHECK em uma policy FOR ALL, o Postgres usa o USING como check
-- implícito para INSERT mas NÃO para UPDATE. Isso permitia que um usuário
-- autenticado fizesse UPDATE em uma linha e trocasse seu campaign_id ou org_id
-- para um valor de outra org — efetivamente movendo dados entre tenants.
--
-- Afeta: campaign_recipients, campaign_logs

ALTER POLICY "recipients_isolation" ON public.campaign_recipients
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

ALTER POLICY "logs_isolation" ON public.campaign_logs
  USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());
