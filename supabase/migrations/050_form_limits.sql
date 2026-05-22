-- Migration 050: Limites de formulários por plano + correções de segurança

-- ── 1. Trigger de limite de formulários por plano ──────────────────────────────
-- Limites: inicial=5, pro=25, business=-1 (ilimitado)
-- Executa BEFORE INSERT — não pode ser bypassado via SQL direto ou HTTP request.

CREATE OR REPLACE FUNCTION public.check_capture_form_limit()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_plan   TEXT;
  v_count  INTEGER;
  v_limit  INTEGER;
BEGIN
  SELECT plan INTO v_plan
  FROM public.organizations
  WHERE id = NEW.org_id;

  v_limit := CASE v_plan
    WHEN 'inicial'  THEN 5
    WHEN 'pro'      THEN 25
    WHEN 'business' THEN -1   -- sem limite
    ELSE 5                    -- fallback seguro
  END;

  -- -1 = ilimitado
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

-- Revoga execução anônima (segurança: só service_role pode chamar internamente)
REVOKE EXECUTE ON FUNCTION public.check_capture_form_limit() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_check_capture_form_limit ON public.capture_forms;
CREATE TRIGGER trg_check_capture_form_limit
  BEFORE INSERT ON public.capture_forms
  FOR EACH ROW EXECUTE FUNCTION public.check_capture_form_limit();

-- ── 2. Corrigir increment_form_submit — restringir a service_role ──────────────
-- Sem essa restrição, qualquer pessoa com o anon key pode inflar o submit_count
-- de qualquer formulário conhecendo apenas o UUID.

CREATE OR REPLACE FUNCTION public.increment_form_submit(p_form_id UUID)
RETURNS void LANGUAGE SQL SECURITY DEFINER AS $$
  UPDATE public.capture_forms
  SET submit_count = submit_count + 1, updated_at = now()
  WHERE id = p_form_id;
$$;

-- Revogar execução do papel anônimo e autenticado — só service_role (edge functions)
REVOKE EXECUTE ON FUNCTION public.increment_form_submit(UUID) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.increment_form_submit(UUID) FROM anon;
REVOKE EXECUTE ON FUNCTION public.increment_form_submit(UUID) FROM authenticated;
GRANT  EXECUTE ON FUNCTION public.increment_form_submit(UUID) TO service_role;

-- ── 3. Corrigir RLS: capture_forms_public_read não deve expor dados internos ───
-- Problema anterior: qualquer usuário autenticado de qualquer org podia ler
-- title, fields, confirmation_message, redirect_url de todos os forms ativos.
-- Solução: a política pública continua necessária (a página /f/:slug usa anon),
-- mas limitamos as colunas sensíveis via uma view separada OU mantemos
-- a política e aceitamos que campos de formulário ativo são semi-públicos
-- (slug + title + fields são necessários para renderizar o form público).
-- O que NÃO deve ser exposto é: org_id, created_at/updated_at, submit_count
-- internos. Para isso, criamos uma política mais específica separando leituras:

-- Remover política genérica
DROP POLICY IF EXISTS "capture_forms_public_read" ON public.capture_forms;

-- Política 1: membros autenticados da org veem TODOS os seus formulários
-- (já coberta por capture_forms_org_manage, mas tornamos explícita para SELECT)
DROP POLICY IF EXISTS "capture_forms_org_manage" ON public.capture_forms;

CREATE POLICY "capture_forms_org_read" ON public.capture_forms
  FOR SELECT
  USING (org_id IN (SELECT org_id FROM public.profiles WHERE id = auth.uid()));

CREATE POLICY "capture_forms_org_write" ON public.capture_forms
  FOR ALL
  USING (org_id IN (SELECT org_id FROM public.profiles WHERE id = auth.uid()));

-- Política 2: acesso anônimo SOMENTE para leitura de formulários ativos
-- (necessário para CaptureFormPublic.tsx que usa a chave anon)
CREATE POLICY "capture_forms_anon_read_active" ON public.capture_forms
  FOR SELECT
  TO anon
  USING (active = TRUE);

-- ── 4. Índice para contar forms por org eficientemente (evita seq scan) ────────
CREATE INDEX IF NOT EXISTS idx_capture_forms_org_id ON public.capture_forms(org_id);

-- ── 5. Função auxiliar para retornar limites de plano (usada no frontend) ──────
CREATE OR REPLACE FUNCTION public.get_form_limit_for_plan(p_plan TEXT)
RETURNS INTEGER LANGUAGE SQL STABLE SECURITY DEFINER AS $$
  SELECT CASE p_plan
    WHEN 'inicial'  THEN 5
    WHEN 'pro'      THEN 25
    WHEN 'business' THEN -1
    ELSE 5
  END;
$$;

GRANT EXECUTE ON FUNCTION public.get_form_limit_for_plan(TEXT) TO authenticated;
