-- Base de Conhecimento (RAG) para o Agente de IA — pgvector.
-- Uma unica base por organizacao; documentos colados como texto puro.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS public.knowledge_base_documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by  uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  title       text NOT NULL,
  content     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.knowledge_base_documents ENABLE ROW LEVEL SECURITY;

CREATE POLICY "knowledge_base_documents_isolation"
  ON public.knowledge_base_documents
  FOR ALL
  USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

CREATE INDEX IF NOT EXISTS idx_kb_documents_org
  ON public.knowledge_base_documents(org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.knowledge_base_chunks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id   uuid NOT NULL REFERENCES public.knowledge_base_documents(id) ON DELETE CASCADE,
  org_id        uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  chunk_index   int NOT NULL,
  chunk_text    text NOT NULL,
  embedding     vector(1536) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.knowledge_base_chunks ENABLE ROW LEVEL SECURITY;

CREATE POLICY "knowledge_base_chunks_isolation"
  ON public.knowledge_base_chunks
  FOR ALL
  USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

CREATE INDEX IF NOT EXISTS idx_kb_chunks_document
  ON public.knowledge_base_chunks(document_id, chunk_index);

-- HNSW: nao precisa re-treinar conforme os dados crescem (diferente de ivfflat)
CREATE INDEX IF NOT EXISTS idx_kb_chunks_embedding_hnsw
  ON public.knowledge_base_chunks
  USING hnsw (embedding vector_cosine_ops);

-- Busca por similaridade, isolada por org dentro da propria funcao.
-- SECURITY DEFINER + restricao a service_role: so a Edge Function pode chamar,
-- nunca o frontend direto (evita vazar o vetor da pergunta de outro contexto).
CREATE OR REPLACE FUNCTION public.match_knowledge_base_chunks(
  p_org_id uuid,
  p_query_embedding vector(1536),
  p_match_count int DEFAULT 5
)
RETURNS TABLE (chunk_text text, similarity float)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT chunk_text, 1 - (embedding <=> p_query_embedding) AS similarity
  FROM public.knowledge_base_chunks
  WHERE org_id = p_org_id
  ORDER BY embedding <=> p_query_embedding
  LIMIT p_match_count;
$$;

REVOKE ALL ON FUNCTION public.match_knowledge_base_chunks(uuid, vector, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_knowledge_base_chunks(uuid, vector, int) TO service_role;
