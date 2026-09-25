-- Migration 530 — Fase 3 (templates ricos): colunas novas em whatsapp_templates
-- e extensão do trigger de proteção (migration 528) pra cobrir também o INSERT.
--
-- Achado de segurança (plano de Fase 3, Bloco 1): a policy de INSERT de
-- whatsapp_templates (migration 516:62) aceita `status='approved'` e
-- `meta_template_id` arbitrários vindos de um usuário comum — squatting de
-- template que a migration 528 só fechou no UPDATE. Esta migration reescreve
-- prevent_whatsapp_template_sensitive_update() pra BEFORE INSERT OR UPDATE,
-- colando a lógica de UPDATE já viva (confirmada via pg_get_functiondef em
-- 2026-09-25, ver docs/superpowers/plans/2026-09-25-whatsapp-oficial-fase3-bloco1-dados-seguranca.md)
-- + bloqueio novo de rejection_reason/synced_at (existiam mas não eram
-- protegidos) + branch de INSERT.

ALTER TABLE public.whatsapp_templates
  ADD COLUMN IF NOT EXISTS media_assets jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS rejection_recommendation text,
  ADD COLUMN IF NOT EXISTS appeal_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_edited_at timestamptz,
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'dizpara';

ALTER TABLE public.whatsapp_templates
  ADD CONSTRAINT whatsapp_templates_source_check CHECK (source IN ('dizpara', 'imported'));

-- Reescreve a função (cola a versão viva inteira da 528 + adiciona os
-- blocos novos). SECURITY DEFINER e search_path idênticos ao original.
CREATE OR REPLACE FUNCTION public.prevent_whatsapp_template_sensitive_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  -- service_role (manage-whatsapp-templates conecta direto assim) passa sem restrição.
  IF current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Fecha o squatting: usuário comum nunca insere um template já
    -- "aprovado" ou com meta_template_id/rejection/appeal/source herdados
    -- de fora. Todo INSERT de fora do service_role nasce rascunho puro.
    NEW.status := 'draft';
    NEW.meta_template_id := NULL;
    NEW.rejection_reason := NULL;
    NEW.rejection_recommendation := NULL;
    NEW.appeal_requested_at := NULL;
    NEW.source := 'dizpara';
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE' a partir daqui -- lógica já viva da migration 528,
  -- mais rejection_reason/synced_at (existiam antes mas nunca eram
  -- protegidos -- achado ao vivo nesta migration).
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
  IF NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason THEN
    RAISE EXCEPTION 'Alteração direta de rejection_reason não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.rejection_recommendation IS DISTINCT FROM OLD.rejection_recommendation THEN
    RAISE EXCEPTION 'Alteração direta de rejection_recommendation não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.synced_at IS DISTINCT FROM OLD.synced_at THEN
    RAISE EXCEPTION 'Alteração direta de synced_at não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.source IS DISTINCT FROM OLD.source THEN
    RAISE EXCEPTION 'Alteração direta de source não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_prevent_whatsapp_template_sensitive_update ON public.whatsapp_templates;
CREATE TRIGGER trg_prevent_whatsapp_template_sensitive_update
  BEFORE INSERT OR UPDATE ON public.whatsapp_templates
  FOR EACH ROW EXECUTE FUNCTION public.prevent_whatsapp_template_sensitive_update();

COMMENT ON COLUMN public.whatsapp_templates.media_assets IS 'Fase 3: referências de mídia (Storage path/mime) por componente do template, ex. {"header": {"path": "...", "mime": "image/jpeg"}}';
COMMENT ON COLUMN public.whatsapp_templates.source IS 'Fase 3: dizpara = criado no estúdio; imported = trazido do WhatsApp Manager via sync';
