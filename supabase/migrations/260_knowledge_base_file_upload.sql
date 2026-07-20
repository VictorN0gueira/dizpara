-- Migration 260: upload de arquivos na Base de Conhecimento
-- Bucket privado + colunas novas em knowledge_base_documents pra guardar o
-- arquivo original (PDF/txt/md) ao lado do texto extraido/colado.

ALTER TABLE public.knowledge_base_documents
  ADD COLUMN IF NOT EXISTS storage_path text,
  ADD COLUMN IF NOT EXISTS file_name text;

INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('knowledge-base-files', 'knowledge-base-files', false, 5242880)
ON CONFLICT (id) DO UPDATE SET
  public          = false,
  file_size_limit = 5242880;

DROP POLICY IF EXISTS "knowledge-base-files-select" ON storage.objects;
DROP POLICY IF EXISTS "knowledge-base-files-insert" ON storage.objects;
DROP POLICY IF EXISTS "knowledge-base-files-delete" ON storage.objects;

-- SELECT: usuario so pode ler/gerar signed URL de arquivos da propria org.
-- Pasta estruturada como: {org_id}/{uuid}-{nome-original}
CREATE POLICY "knowledge-base-files-select"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'knowledge-base-files'
    AND (storage.foldername(name))[1] = (public.my_org_id())::text
  );

-- INSERT: usuario so pode enviar arquivo na pasta da propria org
CREATE POLICY "knowledge-base-files-insert"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'knowledge-base-files'
    AND (storage.foldername(name))[1] = (public.my_org_id())::text
  );

-- DELETE: usuario so pode apagar arquivo da propria org (frontend remove ao
-- apagar o documento; a Edge Function usa service_role pra limpar arquivo
-- orfao, o que ja bypassa RLS e nao depende desta policy)
CREATE POLICY "knowledge-base-files-delete"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'knowledge-base-files'
    AND (storage.foldername(name))[1] = (public.my_org_id())::text
  );
