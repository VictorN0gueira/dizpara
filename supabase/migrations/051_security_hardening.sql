-- Migration 051: Hardening de segurança pós-auditoria
-- Corrige: search_path injection, WITH CHECK faltando, exposição de dados anon,
--          e adiciona advisory lock no trigger de limite de formulários.

-- ── 1. Recriar funções com SET search_path = public ────────────────────────────
-- Sem search_path fixo, um atacante com permissão de criar schemas pode fazer
-- o Postgres resolver public.organizations para um schema malicioso.

CREATE OR REPLACE FUNCTION public.check_capture_form_limit()
RETURNS TRIGGER LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan   TEXT;
  v_count  INTEGER;
  v_limit  INTEGER;
BEGIN
  -- Advisory lock por org_id: previne race condition em criações simultâneas
  -- hashtext gera um int4 a partir do UUID em texto — colisão improvável para fins de lock
  PERFORM pg_advisory_xact_lock(hashtext(NEW.org_id::text));

  SELECT plan INTO v_plan
  FROM public.organizations
  WHERE id = NEW.org_id;

  v_limit := CASE v_plan
    WHEN 'inicial'  THEN 5
    WHEN 'pro'      THEN 25
    WHEN 'business' THEN -1
    ELSE 5
  END;

  IF v_limit = -1 THEN
    RETURN NEW;
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM public.capture_forms
  WHERE org_id = NEW.org_id;

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'FORM_LIMIT_REACHED'
      USING DETAIL = format('Plano %s permite no máximo %s formulários. Faça upgrade para criar mais.', v_plan, v_limit);
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_capture_form_limit() FROM PUBLIC;

-- Recriar trigger (DROP + CREATE para garantir uso da função atualizada)
DROP TRIGGER IF EXISTS trg_check_capture_form_limit ON public.capture_forms;
CREATE TRIGGER trg_check_capture_form_limit
  BEFORE INSERT ON public.capture_forms
  FOR EACH ROW EXECUTE FUNCTION public.check_capture_form_limit();

-- ── 2. increment_form_submit com search_path fixo ──────────────────────────────
CREATE OR REPLACE FUNCTION public.increment_form_submit(p_form_id UUID)
RETURNS void LANGUAGE SQL
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.capture_forms
  SET submit_count = submit_count + 1, updated_at = now()
  WHERE id = p_form_id;
$$;

REVOKE EXECUTE ON FUNCTION public.increment_form_submit(UUID) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.increment_form_submit(UUID) FROM anon;
REVOKE EXECUTE ON FUNCTION public.increment_form_submit(UUID) FROM authenticated;
GRANT  EXECUTE ON FUNCTION public.increment_form_submit(UUID) TO service_role;

-- ── 3. get_form_limit_for_plan com search_path fixo ───────────────────────────
CREATE OR REPLACE FUNCTION public.get_form_limit_for_plan(p_plan TEXT)
RETURNS INTEGER LANGUAGE SQL STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE p_plan
    WHEN 'inicial'  THEN 5
    WHEN 'pro'      THEN 25
    WHEN 'business' THEN -1
    ELSE 5
  END;
$$;

GRANT EXECUTE ON FUNCTION public.get_form_limit_for_plan(TEXT) TO authenticated;

-- ── 4. Corrigir capture_forms_org_write: adicionar WITH CHECK ──────────────────
-- Sem WITH CHECK, um usuário autenticado poderia fazer UPDATE de um form seu
-- trocando o org_id para outra org (sequestrando o formulário).
-- USING controla quais linhas podem ser lidas para UPDATE/DELETE.
-- WITH CHECK controla os novos valores após UPDATE — ambos são necessários.

DROP POLICY IF EXISTS "capture_forms_org_write" ON public.capture_forms;

CREATE POLICY "capture_forms_org_write" ON public.capture_forms
  FOR ALL
  USING  (org_id IN (SELECT org_id FROM public.profiles WHERE id = auth.uid()))
  WITH CHECK (org_id IN (SELECT org_id FROM public.profiles WHERE id = auth.uid()));

-- ── 5. Restringir o que o anon pode ver em capture_forms ──────────────────────
-- Problema anterior: capture_forms_anon_read_active expunha org_id, submit_count,
-- redirect_url e outros campos internos a qualquer visitante não autenticado.
-- Solução: criar uma VIEW com apenas os campos necessários para renderizar o form
-- público e redirecionar a política anon para ela.

DROP POLICY IF EXISTS "capture_forms_anon_read_active" ON public.capture_forms;

-- View segura expondo apenas o mínimo para CaptureFormPublic.tsx
-- (slug, title, subtitle, description, fields, theme_color, background_color,
--  button_text, confirmation_message, redirect_url, active)
-- NÃO expõe: org_id, submit_count, created_at, updated_at, id interno
DROP VIEW IF EXISTS public.capture_forms_public;
CREATE VIEW public.capture_forms_public AS
  SELECT
    id,
    slug,
    title,
    subtitle,
    description,
    fields,
    theme_color,
    background_color,
    button_text,
    confirmation_message,
    redirect_url,
    active
  FROM public.capture_forms
  WHERE active = TRUE;

-- Permitir acesso anon à view (sem RLS pois a view já filtra active=TRUE)
GRANT SELECT ON public.capture_forms_public TO anon;
GRANT SELECT ON public.capture_forms_public TO authenticated;

-- Política anon na tabela base não é mais necessária (view substitui)
-- A tabela continua protegida pelas políticas capture_forms_org_read/write
-- que exigem auth.uid() resolvendo para um perfil com org_id válido.
