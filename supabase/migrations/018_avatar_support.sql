-- Migration 018: Avatar support
-- Cria bucket de avatares e adiciona avatar_url em profiles

-- ─── Bucket avatars (público, 10MB, somente imagens) ─────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'avatars',
  'avatars',
  true,
  10485760,
  ARRAY['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public          = true,
  file_size_limit = 10485760,
  allowed_mime_types = ARRAY['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp'];

-- ─── Coluna avatar_url na tabela profiles ─────────────────────────────────────
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS avatar_url text;

-- ─── RLS: apenas o próprio usuário pode gravar/remover seu avatar ─────────────
-- O caminho é estruturado como: {user_id}/avatar
DROP POLICY IF EXISTS "avatars-insert-own" ON storage.objects;
DROP POLICY IF EXISTS "avatars-update-own" ON storage.objects;
DROP POLICY IF EXISTS "avatars-delete-own" ON storage.objects;
DROP POLICY IF EXISTS "avatars-select-public" ON storage.objects;

CREATE POLICY "avatars-insert-own"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

CREATE POLICY "avatars-update-own"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

CREATE POLICY "avatars-delete-own"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- SELECT é público porque o bucket é público (leitura livre via URL pública)
CREATE POLICY "avatars-select-public"
  ON storage.objects FOR SELECT
  TO public
  USING (bucket_id = 'avatars');
