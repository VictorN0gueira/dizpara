-- Add media support to campaigns
ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS media_url TEXT;
ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS media_type TEXT;

-- Storage bucket for campaign media (public read, auth write)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'campaign-media',
  'campaign-media',
  true,
  52428800, -- 50 MB
  ARRAY['image/jpeg','image/png','image/gif','image/webp','application/pdf','video/mp4','video/quicktime','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document']
)
ON CONFLICT (id) DO NOTHING;

-- Allow authenticated users to upload to their org folder
CREATE POLICY "campaign_media_upload" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'campaign-media');

CREATE POLICY "campaign_media_read" ON storage.objects
  FOR SELECT USING (bucket_id = 'campaign-media');

CREATE POLICY "campaign_media_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'campaign-media');
