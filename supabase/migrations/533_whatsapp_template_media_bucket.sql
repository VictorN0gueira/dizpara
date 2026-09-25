-- Migration 533 — Fase 3: bucket de mídia de templates ricos (header
-- imagem/vídeo/PDF, cards de carrossel). Privado desde o início -- CLAUDE.md
-- já documenta que "bucket privado" != "policy correta" (bucket público=false
-- só fecha /object/public/..., a policy de storage.objects continua valendo
-- pra /object/authenticated/...), então as 3 policies abaixo são
-- obrigatórias, não redundância. Mesmo padrão de campaign-media
-- (003_campaign_media.sql + 017_security_fixes.sql), path {org_id}/{arquivo}.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'whatsapp-template-media',
  'whatsapp-template-media',
  false,
  20971520, -- 20 MB (teto do maior caso, PDF -- v1 do plano: 5MB img / 16MB vídeo / 20MB PDF)
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'application/pdf']
)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "whatsapp-template-media-select"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'whatsapp-template-media' AND (storage.foldername(name))[1] = (public.my_org_id())::text);

CREATE POLICY "whatsapp-template-media-insert"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'whatsapp-template-media' AND (storage.foldername(name))[1] = (public.my_org_id())::text);

CREATE POLICY "whatsapp-template-media-delete"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'whatsapp-template-media' AND (storage.foldername(name))[1] = (public.my_org_id())::text);
