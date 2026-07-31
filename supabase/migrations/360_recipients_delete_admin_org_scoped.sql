-- Ultimate Code Review — Fase 2.5 (ALTO): DELETE cross-tenant em
-- campaign_recipients.
--
-- "recipients_delete_admin" (migration 184) só checa
-- `my_org_role() IN ('owner','admin')` — sem NENHUM filtro de org. Um
-- admin/owner de QUALQUER org pode `DELETE FROM campaign_recipients WHERE
-- id = ...` mirando destinatários de outra org inteira.
--
-- A policy foi deliberadamente escrita sem o EXISTS via `campaigns` (usado
-- pela policy de SELECT) porque, durante o CASCADE de `DELETE FROM
-- campaigns`, a linha da campanha já não existe mais no momento em que a
-- RLS de DELETE em campaign_recipients é avaliada — um EXISTS contra
-- campaigns bloquearia o próprio cascade legítimo.
--
-- Fix: usa `campaign_recipients.org_id` (coluna própria da linha, migration
-- 336) em vez de fazer JOIN com campaigns — sobrevive ao cascade (o valor já
-- está copiado na própria linha, não depende de a campanha ainda existir) e
-- fecha o cross-tenant DELETE.

DROP POLICY IF EXISTS "recipients_delete_admin" ON public.campaign_recipients;

CREATE POLICY "recipients_delete_admin" ON public.campaign_recipients
  FOR DELETE TO authenticated
  USING (
    public.my_org_role() IN ('owner', 'admin')
    AND org_id = public.my_org_id()
  );
