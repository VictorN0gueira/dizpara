-- Ultimate Code Review — Fase 1: Storage expondo dado pessoal publicamente.
--
-- 1.1 (CRÍTICO) `lead-photos`: a migration 344 desligou `buckets.public`, mas
-- nunca dropou a policy `"lead-photos-select-public"` (criada em 248,
-- `FOR SELECT TO public USING (bucket_id = 'lead-photos')`, sem escopo de
-- org). `public=false` só fecha a rota /object/public/... — a rota
-- /object/authenticated/... continua sendo avaliada por RLS, e essa policy
-- dava SELECT irrestrito a QUALQUER role (inclusive anon/authenticated de
-- outra org) para qualquer arquivo do bucket, bastando montar o path
-- `${org_id}/${arquivo}`. Substituída por uma policy escopada por org,
-- espelhando o padrão já usado em `campaign-media` (migration 017).
--
-- 1.2 (CRÍTICO) `campaign-media`: NUNCA foi setado `public=false` — o bucket
-- aceita PDF/DOC/DOCX e continua sendo servido sem qualquer autenticação em
-- /storage/v1/object/public/campaign-media/<org_id>/<arquivo>, mesmo as
-- policies de RLS (que já eram corretas desde 017) sendo irrelevantes para
-- essa rota pública. Corrigido setando `public=false` — o frontend
-- (CampaignCreateModal.tsx) passou a gerar signed URLs em vez de
-- getPublicUrl() para os uploads.
--
-- Efeito colateral corrigido junto: `enqueue_orphan_campaign_media()`
-- (migrations 160/307) casa referências vivas com
-- `media_url LIKE '%campaign-media/' || o.name` — SEM wildcard no final.
-- Uma signed URL sempre termina em `?token=...&expires=...`, então nunca
-- bate nesse LIKE exato: TODO arquivo de campanha ativo passaria a ser
-- tratado como órfão pelo cron semanal e seria apagado do Storage 2h depois
-- de qualquer upload, apesar de estar em uso. Corrigido acrescentando um
-- `%` final nas 4 comparações (campaigns.media_url, campaign_steps.media_url,
-- e as 2 variantes de interactive_image_urls do carrossel).
--
-- Também dropada a policy de DELETE duplicada e sem escopo de org
-- `"campaign_media_delete"` (criada em 003, nunca removida por 163 — que só
-- dropou as de SELECT/INSERT antigas) — com duas policies de DELETE ativas
-- (OR-combinadas), qualquer usuário autenticado de QUALQUER org podia
-- apagar mídia de campanha de outra org. A policy org-scoped
-- "campaign-media-delete" (017) continua valendo sozinha.

-- ── 1.1: lead-photos — troca a policy pública por uma escopada por org ─────
DROP POLICY IF EXISTS "lead-photos-select-public" ON storage.objects;

CREATE POLICY "lead-photos-select-org"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'lead-photos'
    AND (storage.foldername(name))[1] = public.my_org_id()::text
  );

-- ── 1.2: campaign-media — bucket privado ────────────────────────────────────
UPDATE storage.buckets SET public = false WHERE id = 'campaign-media';

-- Remove a policy de DELETE legada sem escopo de org (a org-scoped de 017
-- continua ativa e passa a ser a única regra de DELETE).
DROP POLICY IF EXISTS "campaign_media_delete" ON storage.objects;

-- ── Fix do scan de órfãos: aceitar signed URLs (sufixo ?token=...) ─────────
CREATE OR REPLACE FUNCTION public.enqueue_orphan_campaign_media()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INT := 0;
BEGIN
  INSERT INTO public.pending_storage_deletes (bucket, file_path)
  SELECT 'campaign-media', o.name
  FROM storage.objects o
  WHERE o.bucket_id = 'campaign-media'
    AND o.created_at < NOW() - INTERVAL '2 hours'
    AND NOT EXISTS (
      SELECT 1 FROM public.campaigns c
      WHERE c.media_url LIKE '%campaign-media/' || o.name || '%'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.campaign_steps cs
      WHERE cs.media_url LIKE '%campaign-media/' || o.name || '%'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.campaigns c, public.interactive_image_urls(c.interactive) u
      WHERE u LIKE '%campaign-media/' || o.name || '%'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.campaign_steps cs, public.interactive_image_urls(cs.interactive) u
      WHERE u LIKE '%campaign-media/' || o.name || '%'
    )
  ON CONFLICT (bucket, file_path) DO NOTHING;

  GET DIAGNOSTICS v_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'orphans_enqueued', v_count,
    'scanned_at',       NOW()
  );
END;
$$;
