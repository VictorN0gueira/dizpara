-- Migration 339: Fase 2 da auditoria de veracidade/LGPD (2026-07-30) — aceite de
-- termos com valor probatório real.
--
-- Achados corrigidos:
--   1. O aceite era sobrescrito a cada re-aceite (OrgContext.tsx `acceptTerms`
--      fazia UPDATE direto em profiles) — sem histórico, impossível provar o
--      que foi aceito e quando numa data passada.
--   2. `profile_update_own` (migration 054) não restringe colunas — o próprio
--      usuário podia reescrever accepted_terms_at/terms_version via PATCH
--      direto no PostgREST, tornando o registro repudiável. A migration 141
--      já fechou esse buraco para role/org_id; esta migration estende o mesmo
--      trigger pras colunas de aceite.
--   3. A migration 093 fabricou aceites que nunca aconteceram (accepted_terms_at
--      = created_at, terms_version = '2026-05', pra TODO usuário pré-existente
--      na época). O backfill abaixo marca essas linhas com context='backfill'
--      — registro que afirma um ato inexistente é pior que registro ausente
--      numa fiscalização.

-- ══════════════════════════════════════════════════════════════════════════════
-- 1. Tabela terms_acceptances (append-only — nunca UPDATE/DELETE)
-- ══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.terms_acceptances (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES auth.users(id)  ON DELETE CASCADE,
  terms_version text NOT NULL,
  accepted_at   timestamptz NOT NULL DEFAULT now(),
  ip_address    text,
  user_agent    text,
  context       text NOT NULL DEFAULT 'gate'
    CHECK (context IN ('signup', 'gate', 'invite', 'backfill', 'legacy')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_terms_acceptances_user
  ON public.terms_acceptances (user_id, accepted_at DESC);

ALTER TABLE public.terms_acceptances ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "terms_acceptances_select_own" ON public.terms_acceptances;
CREATE POLICY "terms_acceptances_select_own"
  ON public.terms_acceptances
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());
-- Sem policy de INSERT/UPDATE/DELETE: só a RPC record_terms_acceptance (abaixo,
-- SECURITY DEFINER, roda como dono da tabela) e o backfill desta migration
-- escrevem aqui — mesmo padrão de org_activity_log (migration 170).

-- ══════════════════════════════════════════════════════════════════════════════
-- 2. Backfill: snapshot append-only do que já existia em profiles, com a
--    proveniência correta (não sobrescreve nada, só preenche o histórico).
-- ══════════════════════════════════════════════════════════════════════════════
INSERT INTO public.terms_acceptances (org_id, user_id, terms_version, accepted_at, context)
SELECT
  p.org_id,
  p.id,
  COALESCE(p.terms_version, '2026-05'),
  p.accepted_terms_at,
  -- Fingerprint exato do backfill fabricado pela migration 093 (093:9-12):
  -- accepted_terms_at = created_at E terms_version = '2026-05', setados pra
  -- TODO usuário pré-existente na época, independente de terem aceitado algo.
  CASE
    WHEN p.accepted_terms_at = p.created_at AND p.terms_version = '2026-05'
      THEN 'backfill'
    ELSE 'legacy'
  END
FROM public.profiles p
WHERE p.accepted_terms_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.terms_acceptances t WHERE t.user_id = p.id
  );

-- ══════════════════════════════════════════════════════════════════════════════
-- 3. RPC record_terms_acceptance — único caminho legítimo de escrita.
--    Deriva user_id de auth.uid() (chamada normal, autenticada) OU aceita
--    p_user_id explícito quando o chamador é service_role (único caso real:
--    accept-invite, que cria a conta via admin API sem sessão de cliente ainda
--    existir). Nunca aceita accepted_at do cliente — usa o timestamp do
--    servidor (now()).
-- ══════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.record_terms_acceptance(
  p_version    text,
  p_context    text DEFAULT 'gate',
  p_ip         text DEFAULT NULL,
  p_user_agent text DEFAULT NULL,
  p_user_id    uuid DEFAULT NULL
) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public
AS $$
DECLARE
  v_user_id uuid;
  v_org_id  uuid;
BEGIN
  IF p_version IS NULL OR btrim(p_version) = '' THEN
    RAISE EXCEPTION 'terms_version obrigatória' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_context NOT IN ('signup', 'gate', 'invite') THEN
    RAISE EXCEPTION 'context inválido: %', p_context USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF current_setting('role', true) = 'service_role' AND p_user_id IS NOT NULL THEN
    v_user_id := p_user_id;
  ELSIF auth.uid() IS NOT NULL THEN
    v_user_id := auth.uid();
  ELSE
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT org_id INTO v_org_id FROM public.profiles WHERE id = v_user_id;
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Perfil não encontrado' USING ERRCODE = 'no_data_found';
  END IF;

  INSERT INTO public.terms_acceptances (org_id, user_id, terms_version, ip_address, user_agent, context)
  VALUES (v_org_id, v_user_id, p_version, p_ip, p_user_agent, p_context);

  UPDATE public.profiles
    SET accepted_terms_at = now(),
        terms_version     = p_version
    WHERE id = v_user_id;

  PERFORM public.log_org_event(
    v_org_id, v_user_id, 'terms_accepted', p_version,
    jsonb_build_object('context', p_context)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_terms_acceptance(text, text, text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_terms_acceptance(text, text, text, text, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.record_terms_acceptance(text, text, text, text, uuid) TO authenticated;
-- service_role já tem acesso por padrão (accept-invite, com p_user_id explícito).

-- ══════════════════════════════════════════════════════════════════════════════
-- 4. Torna o aceite não-forjável: estende o trigger de defesa dupla da
--    migration 141 (que já bloqueia role/org_id) pras colunas de aceite.
--    Sem isto, o próprio usuário podia fazer
--      PATCH /profiles?id=eq.<seu_uuid> {"accepted_terms_at":"qualquer data"}
--    e o aceite virava repudiável.
-- ══════════════════════════════════════════════════════════════════════════════
REVOKE UPDATE (accepted_terms_at) ON TABLE public.profiles FROM authenticated;
REVOKE UPDATE (terms_version)     ON TABLE public.profiles FROM authenticated;

CREATE OR REPLACE FUNCTION public.prevent_profile_sensitive_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- service_role e postgres (SECURITY DEFINER functions, ex.: record_terms_acceptance
  -- acima) passam sem restrição.
  IF current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Alteração de papel (role) não permitida diretamente. Use as funções administrativas.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'Alteração de organização não permitida diretamente.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Fase 2 da auditoria de veracidade/LGPD (2026-07-30): aceite de termos só
  -- pela RPC record_terms_acceptance — sessão authenticated tentando reescrever
  -- direto (ex.: PATCH via PostgREST) é bloqueada aqui.
  IF NEW.accepted_terms_at IS DISTINCT FROM OLD.accepted_terms_at THEN
    RAISE EXCEPTION 'Alteração de aceite de termos não permitida diretamente. Use record_terms_acceptance().'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW.terms_version IS DISTINCT FROM OLD.terms_version THEN
    RAISE EXCEPTION 'Alteração de versão de termos não permitida diretamente. Use record_terms_acceptance().'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;
-- O trigger trg_prevent_profile_sensitive_update (migration 141) já existe e
-- aponta pra esta função — CREATE OR REPLACE acima já é suficiente.
