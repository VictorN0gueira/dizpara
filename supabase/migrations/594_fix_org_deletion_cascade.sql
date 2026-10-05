-- 594: CORRIGE a exclusao de conta do owner unico, que falhava desde as colunas dinamicas do Kanban
-- (Fase C, 2026-10-05, achado ao testar o resumo da migration 595).
--
-- Defeito (confirmado ao vivo ANTES desta migration, como `authenticated`, em transacao desfeita):
--   delete_operator_account -> DELETE FROM organizations -> CASCADE em pipeline_stages ->
--   ERROR: estagio de sistema "novo" nao pode ser excluido  (protect_system_pipeline_stage_trigger)
-- O trigger que protege as etapas de sistema (is_system) nao distinguia "alguem apagando uma etapa" de
-- "a org inteira esta sendo apagada". Resultado: o dono unico NAO conseguia excluir a conta (direito do
-- titular, LGPD art. 18) e o delete-account ja tinha cancelado a assinatura no Stripe quando a RPC falhava.
--
-- Correcao: a etapa so e liberada quando a ORG-PAI JA NAO EXISTE (o CASCADE roda depois do DELETE da org, e
-- o trigger enxerga a exclusao). Cobre TODO caminho que apaga uma org, sem depender de quem chama. Apagar uma
-- etapa de sistema com a org viva continua negado.
--
-- SECURITY DEFINER + search_path fixo: a checagem tem que ver a linha de organizations independente da RLS de
-- quem dispara (sem isso, um chamador que nao enxerga a org leria "nao existe" e apagaria a etapa de sistema).
-- A funcao so le organizations e nao tem GRANT para API (funcao de trigger nao e exposta pelo PostgREST).
--
-- A definicao abaixo e a VIVA (pg_get_functiondef em 2026-10-05) + so as linhas marcadas "594". Se mexer nesta
-- funcao de novo, cole a definicao viva, nunca esta copia (armadilha "logica perdida em CREATE OR REPLACE").

CREATE OR REPLACE FUNCTION public.protect_system_pipeline_stage()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER                      -- 594
 SET search_path TO 'public'           -- 594
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- 594: org inteira sendo apagada (CASCADE) -> libera.
    IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = OLD.org_id) THEN
      RETURN OLD;
    END IF;
    IF OLD.is_system THEN
      RAISE EXCEPTION 'estágio de sistema "%" não pode ser excluído', OLD.status
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.is_system
     AND (NEW.status <> OLD.status OR NEW.is_system IS DISTINCT FROM OLD.is_system) THEN
    RAISE EXCEPTION 'o estágio de sistema "%" não pode ter seu identificador ou flag de sistema alterados', OLD.status
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$function$;

-- Funcao de trigger: ninguem precisa chamar. Nomear as 3 roles (REVOKE so de PUBLIC e no-op neste projeto).
REVOKE ALL ON FUNCTION public.protect_system_pipeline_stage() FROM PUBLIC, anon, authenticated;

-- Verificacao: a funcao viva tem a checagem e continua trigger BEFORE DELETE OR UPDATE.
DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'protect_system_pipeline_stage'
       AND p.prosecdef AND p.prosrc LIKE '%NOT EXISTS (SELECT 1 FROM public.organizations%'
  ) THEN
    RAISE EXCEPTION 'correcao 594 nao aplicada em protect_system_pipeline_stage';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
     WHERE t.tgrelid = 'public.pipeline_stages'::regclass AND t.tgname = 'protect_system_pipeline_stage_trigger'
       AND (t.tgtype & 8) = 8 AND (t.tgtype & 16) = 16
  ) THEN
    RAISE EXCEPTION 'protect_system_pipeline_stage_trigger deixou de existir ou perdeu DELETE/UPDATE';
  END IF;
END
$verify$;
