-- Migration 017: Security fixes
-- HIGH-01: Storage bucket RLS — isolamento por tenant
-- HIGH-07: Revogar EXECUTE de my_org_id() do role anon

-- ─── HIGH-07: Revogar acesso anon à função my_org_id ─────────────────────────
-- A função usa SECURITY DEFINER, o que significa que qualquer usuário que consiga
-- chamá-la executa com permissões de owner. anon não deveria ter acesso.
REVOKE EXECUTE ON FUNCTION public.my_org_id() FROM anon;

-- ─── HIGH-01: Storage bucket "campaign-media" — RLS por tenant ───────────────
-- Sem as policies abaixo, qualquer usuário autenticado pode fazer upload em
-- qualquer pasta do bucket, incluindo pastas de outros orgs.

-- Remover policies permissivas existentes se houver
DO $$
BEGIN
  -- Tentar remover policies genéricas; não falha se não existirem
  BEGIN
    DROP POLICY IF EXISTS "Authenticated users can upload campaign media" ON storage.objects;
  EXCEPTION WHEN undefined_object THEN NULL;
  END;
  BEGIN
    DROP POLICY IF EXISTS "Authenticated users can read campaign media" ON storage.objects;
  EXCEPTION WHEN undefined_object THEN NULL;
  END;
  BEGIN
    DROP POLICY IF EXISTS "campaign-media-select" ON storage.objects;
  EXCEPTION WHEN undefined_object THEN NULL;
  END;
  BEGIN
    DROP POLICY IF EXISTS "campaign-media-insert" ON storage.objects;
  EXCEPTION WHEN undefined_object THEN NULL;
  END;
  BEGIN
    DROP POLICY IF EXISTS "campaign-media-delete" ON storage.objects;
  EXCEPTION WHEN undefined_object THEN NULL;
  END;
END
$$;

-- SELECT: usuário só pode ler arquivos do seu próprio org
-- A pasta é estruturada como: {org_id}/{filename}
CREATE POLICY "campaign-media-select"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'campaign-media'
    AND (storage.foldername(name))[1] = (public.my_org_id())::text
  );

-- INSERT: usuário só pode fazer upload na pasta do seu próprio org
CREATE POLICY "campaign-media-insert"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'campaign-media'
    AND (storage.foldername(name))[1] = (public.my_org_id())::text
  );

-- DELETE: usuário só pode deletar arquivos do seu próprio org
CREATE POLICY "campaign-media-delete"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'campaign-media'
    AND (storage.foldername(name))[1] = (public.my_org_id())::text
  );

-- ─── Comentário de instrução ───────────────────────────────────────────────────
-- IMPORTANTE: Após aplicar esta migration, confirme que o upload de mídia de campanha
-- no frontend salva os arquivos no caminho: {org_id}/{filename}
-- Exemplo: "ekexwfgkvimblauzuybn-org-uuid/arquivo.jpg"
-- Se o frontend usar outro esquema de caminho, a policy de INSERT vai rejeitar o upload.
