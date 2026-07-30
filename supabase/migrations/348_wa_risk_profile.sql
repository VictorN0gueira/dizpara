-- Fase 3 do plano Anti-ban v3: perfil de risco por chip (conservador/
-- equilibrado/agressivo/livre) + mecanismo de prova do "Modo Livre".
--
-- risk_profile é escrito hoje só via UPDATE direto em whatsapp_instances
-- pelo cliente (RLS "whatsapp_instances_update_admin" já restringe a
-- owner/admin da própria org — nenhuma policy nova é necessária, ela cobre
-- qualquer coluna da linha). O que falta é: (a) um gate server-side que
-- IMPEÇA gravar 'livre' sem aceite registrado do termo vigente — decisão do
-- plano: "sem ele o perfil não pode ser gravado (validação no servidor, não
-- só na UI)" — e (b) registrar toda troca de perfil na linha do tempo.
--
-- terms_acceptances (339_terms_acceptance_history.sql) já é exatamente a
-- tabela append-only (sem UPDATE/DELETE pra ninguém) que "computar como
-- prova" exige — reusada aqui via ADD COLUMN instance_id, em vez de criar
-- mecanismo novo.

BEGIN;

-- 1. Perfil de risco por chip.
ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS risk_profile text NOT NULL DEFAULT 'equilibrado'
    CHECK (risk_profile IN ('conservador', 'equilibrado', 'agressivo', 'livre'));

COMMENT ON COLUMN public.whatsapp_instances.risk_profile IS
  'Perfil de risco anti-ban do chip. "livre" desliga todas as travas comportamentais (Fase 3.4 do plano Anti-ban v3) e só pode ser gravado com aceite ativo em terms_acceptances (ver trigger enforce_wa_unrestricted_mode_gate).';

-- 2. terms_acceptances ganha instance_id (nullable — aceites gerais de
-- Termos de Uso continuam sem instância) e os dois novos contexts.
ALTER TABLE public.terms_acceptances
  ADD COLUMN IF NOT EXISTS instance_id uuid REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE;

-- accepted_at usa now(), estável dentro de uma mesma transação — duas
-- linhas inseridas na mesma transação (ex.: um retry, um script) podem
-- empatar no timestamp. seq é uma sequência (nextval nunca é transacional)
-- e dá ordem estritamente crescente entre linhas, garantindo que o gate
-- abaixo sempre ache o evento realmente mais recente pra este instance_id.
ALTER TABLE public.terms_acceptances
  ADD COLUMN IF NOT EXISTS seq bigserial;

CREATE INDEX IF NOT EXISTS idx_terms_acceptances_instance
  ON public.terms_acceptances (instance_id, seq DESC)
  WHERE instance_id IS NOT NULL;

ALTER TABLE public.terms_acceptances DROP CONSTRAINT IF EXISTS terms_acceptances_context_check;
ALTER TABLE public.terms_acceptances ADD CONSTRAINT terms_acceptances_context_check
  CHECK (context IN ('signup', 'gate', 'invite', 'backfill', 'legacy', 'wa_unrestricted', 'wa_unrestricted_revoked'));

-- 3. Versão vigente do termo do Modo Livre, isolada numa função — bump aqui
-- (nova migration) exige novo aceite, sem precisar reescrever o trigger.
-- Manter em sincronia com UNRESTRICTED_TERM_VERSION em src/lib/unrestrictedTerm.ts.
CREATE OR REPLACE FUNCTION public.current_unrestricted_term_version()
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT '2026-07-livre'
$$;

-- 4. record_terms_acceptance ganha p_instance_id e os dois novos contexts.
-- Os contexts 'wa_unrestricted'/'wa_unrestricted_revoked' são tratados à
-- parte: exigem instance_id + papel owner/admin (mesma restrição de quem
-- pode gravar risk_profile), e NÃO tocam public.profiles — esse UPDATE é
-- específico do fluxo geral de Termos de Uso por usuário e não faz sentido
-- para um aceite por instância.
CREATE OR REPLACE FUNCTION public.record_terms_acceptance(
  p_version     text,
  p_context     text DEFAULT 'gate',
  p_ip          text DEFAULT NULL,
  p_user_agent  text DEFAULT NULL,
  p_user_id     uuid DEFAULT NULL,
  p_instance_id uuid DEFAULT NULL
) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
AS $$
DECLARE
  v_user_id uuid;
  v_org_id  uuid;
  v_role    text;
  v_inst_org uuid;
BEGIN
  IF p_version IS NULL OR btrim(p_version) = '' THEN
    RAISE EXCEPTION 'terms_version obrigatória' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_context NOT IN ('signup', 'gate', 'invite', 'wa_unrestricted', 'wa_unrestricted_revoked') THEN
    RAISE EXCEPTION 'context inválido: %', p_context USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF current_setting('role', true) = 'service_role' AND p_user_id IS NOT NULL THEN
    v_user_id := p_user_id;
  ELSIF auth.uid() IS NOT NULL THEN
    v_user_id := auth.uid();
  ELSE
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT org_id, role INTO v_org_id, v_role FROM public.profiles WHERE id = v_user_id;
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Perfil não encontrado' USING ERRCODE = 'no_data_found';
  END IF;

  IF p_context IN ('wa_unrestricted', 'wa_unrestricted_revoked') THEN
    IF p_instance_id IS NULL THEN
      RAISE EXCEPTION 'instance_id obrigatório para o context %', p_context USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_role NOT IN ('owner', 'admin') THEN
      RAISE EXCEPTION 'Só owner/admin pode registrar aceite do Modo Livre' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT org_id INTO v_inst_org FROM public.whatsapp_instances WHERE id = p_instance_id;
    IF v_inst_org IS NULL OR v_inst_org <> v_org_id THEN
      RAISE EXCEPTION 'Instância não encontrada nesta organização' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  INSERT INTO public.terms_acceptances (org_id, user_id, terms_version, ip_address, user_agent, context, instance_id)
  VALUES (v_org_id, v_user_id, p_version, p_ip, p_user_agent, p_context, p_instance_id);

  IF p_context IN ('wa_unrestricted', 'wa_unrestricted_revoked') THEN
    PERFORM public.log_org_event(v_org_id, v_user_id, p_context, p_version, jsonb_build_object('instance_id', p_instance_id));
  ELSE
    PERFORM set_config('app.trusted_terms_update', 'true', true);

    UPDATE public.profiles
      SET accepted_terms_at = now(),
          terms_version     = p_version
      WHERE id = v_user_id;

    PERFORM set_config('app.trusted_terms_update', 'false', true);

    PERFORM public.log_org_event(
      v_org_id, v_user_id, 'terms_accepted', p_version,
      jsonb_build_object('context', p_context)
    );
  END IF;
END;
$$;

-- 5. Gate: 'livre' só pode ser gravado com o aceite mais recente do
-- instance_id sendo 'wa_unrestricted' na versão vigente (não revogado, não
-- desatualizado). Cobre INSERT (chip novo já nascendo em 'livre', caso
-- exótico mas não impossível de existir por backfill futuro) e toda
-- transição de UPDATE em direção a 'livre'.
CREATE OR REPLACE FUNCTION public.enforce_wa_unrestricted_mode_gate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_latest_context text;
  v_latest_version text;
BEGIN
  IF NEW.risk_profile = 'livre' AND (TG_OP = 'INSERT' OR OLD.risk_profile IS DISTINCT FROM 'livre') THEN
    SELECT context, terms_version INTO v_latest_context, v_latest_version
    FROM public.terms_acceptances
    WHERE instance_id = NEW.id
      AND context IN ('wa_unrestricted', 'wa_unrestricted_revoked')
    ORDER BY seq DESC
    LIMIT 1;

    IF v_latest_context IS DISTINCT FROM 'wa_unrestricted'
       OR v_latest_version IS DISTINCT FROM public.current_unrestricted_term_version() THEN
      RAISE EXCEPTION 'Modo Livre exige aceite registrado do termo vigente para esta instância' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_wa_unrestricted_mode_gate ON public.whatsapp_instances;
CREATE TRIGGER trg_enforce_wa_unrestricted_mode_gate
  BEFORE INSERT OR UPDATE OF risk_profile ON public.whatsapp_instances
  FOR EACH ROW EXECUTE FUNCTION public.enforce_wa_unrestricted_mode_gate();

-- 6. Toda troca de risk_profile entra na linha do tempo (org_activity_log
-- hoje; Fase 7 do plano acrescenta granularidade por chip em
-- whatsapp_instance_events quando essa tabela existir).
CREATE OR REPLACE FUNCTION public.log_wa_risk_profile_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.risk_profile IS DISTINCT FROM OLD.risk_profile THEN
    PERFORM public.log_org_event(
      NEW.org_id, auth.uid(), 'wa_risk_profile_changed', NEW.instance_name,
      jsonb_build_object('from', OLD.risk_profile, 'to', NEW.risk_profile, 'instance_id', NEW.id)
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_wa_risk_profile_change ON public.whatsapp_instances;
CREATE TRIGGER trg_log_wa_risk_profile_change
  AFTER UPDATE OF risk_profile ON public.whatsapp_instances
  FOR EACH ROW EXECUTE FUNCTION public.log_wa_risk_profile_change();

COMMIT;
