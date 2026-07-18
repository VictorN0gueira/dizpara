-- Migration 248: bucket lead-photos
-- collect-leads (supabase/functions/collect-leads/index.ts:81) já faz upload
-- de fotos de leads (Google Places) neste bucket via service_role, mas ele
-- nunca foi criado por migration — provavelmente criado manualmente no
-- Supabase Cloud antes da migração para self-hosted. Sem o bucket, o upload
-- falha em silêncio e os leads ficam sem foto.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'lead-photos',
  'lead-photos',
  true,
  5242880,
  ARRAY['image/jpeg', 'image/jpg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public             = true,
  file_size_limit    = 5242880,
  allowed_mime_types = ARRAY['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

-- Upload é feito só por collect-leads via service_role (bypassa RLS) —
-- não há policy de INSERT/UPDATE/DELETE para usuários comuns.
-- SELECT é público porque o bucket é público (leitura livre via URL pública).
DROP POLICY IF EXISTS "lead-photos-select-public" ON storage.objects;

CREATE POLICY "lead-photos-select-public"
  ON storage.objects FOR SELECT
  TO public
  USING (bucket_id = 'lead-photos');
