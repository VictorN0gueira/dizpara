-- Migration 575: check_capture_form_limit() passa a serializar INSERTs da mesma
-- org com FOR UPDATE.
--
-- CAUSA RAIZ (achado ao construir o POST /v1/forms da API pública, 2026-10-02):
-- a função lia o plano e fazia `SELECT COUNT(*)` SEM nenhum lock, então dois
-- INSERTs simultâneos da mesma org (2 abas, requisição retentada, ou um script
-- na API) liam a mesma contagem e AMBOS passavam -- a org ficava com 1+ formulário
-- acima do limite do plano. É exatamente a classe de bug do CLAUDE.md
-- ("FOR SHARE/sem lock não serializa", migrations 231/493), que nunca tinha sido
-- replicada para este trigger. A API torna a corrida mais fácil de provocar que a
-- UI, então fecha-se agora.
--
-- FIX: `SELECT plan ... FROM organizations WHERE id = NEW.org_id FOR UPDATE` --
-- mesma técnica de enforce_flow_automations_limit (231) e dos 5 triggers da 493.
--
-- ARMADILHA DO CLAUDE.md (CREATE OR REPLACE perde lógica): o corpo abaixo é a
-- definição VIVA inteira (pg_get_functiondef em 2026-10-02) + SÓ o FOR UPDATE.
-- Os limites continuam hardcoded neste CASE (basico 1 / inicial 5 / pro 25 /
-- business ilimitado) -- NÃO passam por plan_resource_limit, então os limites
-- por org do plano Business "sob medida" (migration 536) ainda não se aplicam a
-- formulários; mudar isso é decisão de produto, fora do escopo desta correção.
-- Mesma assinatura => o ACL existente é preservado (sem GRANT/REVOKE aqui).

CREATE OR REPLACE FUNCTION public.check_capture_form_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_plan   TEXT;
  v_count  INTEGER;
  v_limit  INTEGER;
BEGIN
  -- FOR UPDATE: serializa os INSERTs concorrentes da MESMA org (a 2ª transação
  -- espera a 1ª commitar e então enxerga a contagem já atualizada).
  SELECT plan INTO v_plan
  FROM public.organizations
  WHERE id = NEW.org_id
  FOR UPDATE;

  v_limit := CASE v_plan
    WHEN 'basico'   THEN 1    -- básico: 1 formulário
    WHEN 'inicial'  THEN 5
    WHEN 'pro'      THEN 25
    WHEN 'business' THEN -1   -- sem limite
    ELSE 1                    -- fallback conservador
  END;

  IF v_limit = -1 THEN RETURN NEW; END IF;

  SELECT COUNT(*) INTO v_count
  FROM public.capture_forms
  WHERE org_id = NEW.org_id;

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'FORM_LIMIT_REACHED'
      USING DETAIL = format('Plano %s permite no máximo %s formulário(s). Faça upgrade para criar mais.', v_plan, v_limit);
  END IF;

  RETURN NEW;
END;
$function$;

NOTIFY pgrst, 'reload schema';
