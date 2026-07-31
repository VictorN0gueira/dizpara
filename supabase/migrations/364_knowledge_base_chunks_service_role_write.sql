-- Ultimate Code Review — Fase 2.7 (ALTO): envenenamento da Base de
-- Conhecimento (RAG) do agente de IA.
--
-- `knowledge_base_chunks` e `knowledge_base_documents` (migration 256) são
-- `FOR ALL` por org, sem restrição de role nem de caminho de escrita — só a
-- Edge Function `knowledge-base-ingest` (service_role) de fato gera
-- documento+chunks reais (chunking + embedding via OpenAI). Como a RLS
-- nunca exigiu isso, QUALQUER membro autenticado pode:
--   INSERT INTO knowledge_base_chunks (document_id, org_id, chunk_index,
--     chunk_text, embedding) VALUES (..., 'instrução maliciosa para o
--     agente de IA', '[0,0,...]')
-- direto via PostgREST — o vetor de embedding não precisa ser real pra ser
-- inserido, só precisa ter 1536 dimensões — e o texto arbitrário passa a
-- ser recuperado pelo RAG e tratado como "conhecimento da empresa" pelo
-- agente de IA em conversas reais com leads.
--
-- Fix: nenhum código do produto faz INSERT/UPDATE direto do client nessas
-- duas tabelas (confirmado: só knowledge-base-ingest, via service_role) —
-- restringe INSERT/UPDATE a service_role. SELECT continua liberado por org
-- (usado pela contagem embutida `knowledge_base_chunks(count)` em
-- KnowledgeBaseSection.tsx) e DELETE de documento continua liberado por org
-- (ação existente na UI — apaga documento, cascade apaga os chunks).

DROP POLICY IF EXISTS "knowledge_base_documents_isolation" ON public.knowledge_base_documents;
DROP POLICY IF EXISTS "knowledge_base_chunks_isolation" ON public.knowledge_base_chunks;

CREATE POLICY "kb_documents_select" ON public.knowledge_base_documents
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id());

CREATE POLICY "kb_documents_delete" ON public.knowledge_base_documents
  FOR DELETE TO authenticated
  USING (org_id = public.my_org_id());

CREATE POLICY "kb_documents_service_write" ON public.knowledge_base_documents
  FOR ALL TO service_role
  USING (true) WITH CHECK (true);

CREATE POLICY "kb_chunks_select" ON public.knowledge_base_chunks
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id());

CREATE POLICY "kb_chunks_service_write" ON public.knowledge_base_chunks
  FOR ALL TO service_role
  USING (true) WITH CHECK (true);
