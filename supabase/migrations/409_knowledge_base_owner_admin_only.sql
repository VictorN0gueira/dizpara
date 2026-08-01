-- Achado 17.5 (Ultimate Code Review): a UI de Configurações mostra a Base
-- de Conhecimento (RAG) só pra owner, mas o backend (migration 364)
-- permite SELECT/DELETE em knowledge_base_documents/knowledge_base_chunks
-- pra QUALQUER membro autenticado da org — divergência real: um vendedor
-- comum, chamando a API diretamente (fora da UI), lê e apaga documentos
-- da base de conhecimento usada pelo Agente de IA em toda a organização,
-- mesmo nunca vendo a seção na tela.
--
-- Fix: restringe SELECT/DELETE a owner/admin, igual ao padrão já usado em
-- get_org_activity_log (migration 397). INSERT/UPDATE continuam
-- service_role-only (migration 364, sem mudança — só a Edge Function
-- knowledge-base-ingest escreve).

DROP POLICY IF EXISTS "kb_documents_select" ON public.knowledge_base_documents;
DROP POLICY IF EXISTS "kb_documents_delete" ON public.knowledge_base_documents;
DROP POLICY IF EXISTS "kb_chunks_select" ON public.knowledge_base_chunks;

CREATE POLICY "kb_documents_select" ON public.knowledge_base_documents
  FOR SELECT TO authenticated
  USING (
    org_id = public.my_org_id()
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('owner', 'admin'))
  );

CREATE POLICY "kb_documents_delete" ON public.knowledge_base_documents
  FOR DELETE TO authenticated
  USING (
    org_id = public.my_org_id()
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('owner', 'admin'))
  );

CREATE POLICY "kb_chunks_select" ON public.knowledge_base_chunks
  FOR SELECT TO authenticated
  USING (
    org_id = public.my_org_id()
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('owner', 'admin'))
  );
