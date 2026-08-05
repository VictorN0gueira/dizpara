-- Suporte a anexos em templates de campanha (upload ou link externo) — ver
-- docs/superpowers/specs/2026-08-05-campaign-template-attachments-design.md.
ALTER TABLE public.platform_campaign_templates
  ADD COLUMN media_url  text,
  ADD COLUMN media_type text;

-- Bucket dedicado — não reaproveita campaign-media (migration 003), cujas
-- policies são escopadas por pasta de org_id: conteúdo de plataforma não
-- tem org. Mesmo limite/tipos aceitos já usados em campaign-media.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'platform-campaign-media',
  'platform-campaign-media',
  false,
  52428800, -- 50 MB
  ARRAY['image/jpeg','image/png','image/gif','image/webp','application/pdf','video/mp4','video/quicktime','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document']
)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "platform_campaign_media_insert" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'platform-campaign-media' AND is_platform_admin());

CREATE POLICY "platform_campaign_media_select" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'platform-campaign-media' AND is_platform_admin());

CREATE POLICY "platform_campaign_media_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'platform-campaign-media' AND is_platform_admin());
