-- Fecha um achado de segurança registrado como LOW/dormente desde a revisão
-- da Task 11 do Bloco A (webhook Meta, 2026-09-20): a policy de RLS
-- whatsapp_templates_update_admin (migration 516) libera QUALQUER coluna da
-- linha pra admin/owner da própria org, incluindo meta_template_id, status,
-- org_id e instance_id. Na época foi classificado como "dormente" porque
-- nenhum código ainda escrevia meta_template_id de verdade (submissão de
-- template pra Meta era Fase 4/Bloco C, que não existia ainda). Bloco C
-- (submissão) e Bloco F (estúdio de templates, UI) já estão em produção
-- desde 2026-09-21 -- este achado deixou de ser dormente.
--
-- Risco real: meta_template_id tem UNIQUE INDEX parcial global (migration
-- 516), o que já limita bastante o cenário de colisão (uma org não consegue
-- copiar o meta_template_id JÁ USADO por outra), mas nada impede uma org de
-- ESCREVER um valor arbitrário ANTES da Meta atribuir esse mesmo ID de
-- verdade pra outra org -- um "squatting" de ID, que faria
-- handleTemplateStatusUpdate() (meta-whatsapp-webhook) resolver o evento
-- pra linha ERRADA (da org que fez o squatting) em vez da linha real.
-- Também nada impede uma org de escrever status='approved' diretamente,
-- fingindo aprovação da Meta sem ter passado pela revisão real, ou
-- reatribuir a linha pra outra org_id/instance_id.
--
-- Fix: mesmo padrão já usado 2x neste projeto (prevent_whatsapp_instance_sensitive_update,
-- prevent_profile_sensitive_update) -- trigger BEFORE UPDATE que bloqueia as
-- colunas sensíveis, com bypass explícito pra service_role (a Edge Function
-- manage-whatsapp-templates conecta com SUPABASE_SERVICE_ROLE_KEY direto,
-- não via RPC SECURITY DEFINER chamada por sessão authenticated -- então o
-- bypass simples de current_setting('role') já basta, sem precisar do GUC
-- de "trusted update" usado em prevent_profile_sensitive_update).
--
-- Colunas protegidas: meta_template_id, status, org_id, instance_id --
-- nunca category/name/language/components/variable_map, que o cliente
-- autenticado legitimamente edita pra templates em rascunho/rejeitados
-- (TemplateEditorModal.tsx, persist() com isEditableInPlace).
CREATE OR REPLACE FUNCTION public.prevent_whatsapp_template_sensitive_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- service_role (manage-whatsapp-templates conecta direto assim) passa sem restrição.
  IF current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF NEW.meta_template_id IS DISTINCT FROM OLD.meta_template_id THEN
    RAISE EXCEPTION 'Alteração direta de meta_template_id não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'Alteração direta de status não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'Alteração direta de org_id não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.instance_id IS DISTINCT FROM OLD.instance_id THEN
    RAISE EXCEPTION 'Alteração direta de instance_id não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_whatsapp_template_sensitive_update() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_prevent_whatsapp_template_sensitive_update ON public.whatsapp_templates;
CREATE TRIGGER trg_prevent_whatsapp_template_sensitive_update
  BEFORE UPDATE ON public.whatsapp_templates
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_whatsapp_template_sensitive_update();
