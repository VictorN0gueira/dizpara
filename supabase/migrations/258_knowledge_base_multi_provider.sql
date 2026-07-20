-- Multiplos providers de embeddings na Base de Conhecimento.
-- Cada organizacao fica travada num unico provider por vez, pois embeddings
-- de dimensoes diferentes nao sao comparaveis entre si por cosseno.

-- Remove a dimensao fixa (1536) da coluna — providers diferentes produzem
-- vetores de dimensoes diferentes (768 a 1536 nesta v1). O indice HNSW exige
-- dimensao fixa, entao e removido; a busca passa a ser exata, sempre
-- escopada por org_id primeiro (bases pequenas, custo de scan desprezivel).
ALTER TABLE public.knowledge_base_chunks ALTER COLUMN embedding TYPE vector;
DROP INDEX IF EXISTS public.idx_kb_chunks_embedding_hnsw;

-- Rastreia qual provider/dimensao a organizacao ja usa, pra bloquear a
-- ingestao de um provider diferente antes de gravar (ver Task 3).
ALTER TABLE public.knowledge_base_documents
  ADD COLUMN IF NOT EXISTS embedding_provider text NOT NULL DEFAULT 'openai',
  ADD COLUMN IF NOT EXISTS embedding_dimension int NOT NULL DEFAULT 1536;

ALTER TABLE public.knowledge_base_documents ALTER COLUMN embedding_provider DROP DEFAULT;
ALTER TABLE public.knowledge_base_documents ALTER COLUMN embedding_dimension DROP DEFAULT;

-- Recriada do zero (nao CREATE OR REPLACE) porque o tipo do parametro
-- p_query_embedding muda de vector(1536) pra vector — assinatura diferente.
DROP FUNCTION IF EXISTS public.match_knowledge_base_chunks(uuid, vector, int);

CREATE FUNCTION public.match_knowledge_base_chunks(
  p_org_id uuid,
  p_query_embedding vector,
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
    AND vector_dims(embedding) = vector_dims(p_query_embedding)
  ORDER BY embedding <=> p_query_embedding
  LIMIT p_match_count;
$$;

REVOKE ALL ON FUNCTION public.match_knowledge_base_chunks(uuid, vector, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_knowledge_base_chunks(uuid, vector, int) TO service_role;
