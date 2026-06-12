-- Migration 186: Corrigir 403 persistente ao excluir campanha em status 'enviando'
--
-- Raiz do problema:
--   O DELETE direto na tabela campaigns via PostgREST executa os cascades
--   (campaign_recipients, email_tracking_links, campaign_steps) no contexto
--   do usuário autenticado, sujeito a RLS. Vários triggers na cadeia de
--   cascade não são SECURITY DEFINER e tentam acessar tabelas com RLS
--   estrita (ex: pending_storage_deletes sem policies, ou JOINs em linhas
--   que já estão sendo deletadas na mesma transação — "MVCC visibility bug").
--
--   Migrações 184 e 185 cobriram campaign_recipients e email_tracking_links,
--   mas outros triggers (trg_fn_campaigns_media_cleanup via campaign_steps,
--   sync_campaign_total_on_recipient_delete) ainda podem falhar dependendo do
--   estado da campanha.
--
-- Solução:
--   Encapsular o DELETE em uma função SECURITY DEFINER. Todas as operações
--   filhas (cascades, triggers) passam a rodar como postgres (superuser),
--   que bypassa RLS completamente. A verificação de autorização é feita
--   dentro da função antes de qualquer deleção.

CREATE OR REPLACE FUNCTION public.delete_campaign(p_campaign_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid;
  v_role   text;
BEGIN
  -- 1. Verificar que a campanha existe e recuperar org_id
  SELECT org_id INTO v_org_id
  FROM public.campaigns
  WHERE id = p_campaign_id;

  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'campaign_not_found'
      USING HINT = 'Campanha não encontrada ou já excluída';
  END IF;

  -- 2. Verificar que o usuário autenticado é owner ou admin desta org
  SELECT role INTO v_role
  FROM public.profiles
  WHERE id = auth.uid() AND org_id = v_org_id;

  IF v_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'permission_denied'
      USING HINT = 'Apenas owner ou admin pode excluir campanhas';
  END IF;

  -- 3. Excluir (cascades e triggers rodam como postgres — RLS bypassed)
  DELETE FROM public.campaigns WHERE id = p_campaign_id;
END;
$$;

-- Revogar do public/anon e conceder apenas para authenticated
REVOKE ALL ON FUNCTION public.delete_campaign(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_campaign(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.delete_campaign(uuid) TO authenticated;
