-- Migration 093: LGPD Compliance — consent tracking + account deletion RPC + audit log retention

-- 1. Registrar data e versão dos termos aceitos no signup
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS accepted_terms_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS terms_version     TEXT DEFAULT '2026-05';

-- Backfill retroativo (created_at como proxy para usuários existentes)
UPDATE public.profiles
  SET accepted_terms_at = created_at,
      terms_version     = '2026-05'
  WHERE accepted_terms_at IS NULL;

-- 2. Consentimento em leads vindos de formulários públicos
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS consent_given BOOLEAN    DEFAULT false,
  ADD COLUMN IF NOT EXISTS consent_at   TIMESTAMPTZ;

-- 3. Retenção do admin_audit_log (IP é dado pessoal — 2 anos)
DO $$ BEGIN
  PERFORM cron.unschedule('dizpara-audit-log-cleanup');
EXCEPTION WHEN OTHERS THEN NULL;
END; $$;

SELECT cron.schedule(
  'dizpara-audit-log-cleanup',
  '0 5 * * 0',  -- domingo 05:00 UTC = 02:00 BRT
  $$ DELETE FROM public.admin_audit_log
     WHERE created_at < NOW() - INTERVAL '2 years'; $$
);

-- 4. RPC para deleção de conta do operador (SECURITY DEFINER)
CREATE OR REPLACE FUNCTION public.delete_operator_account(p_user_id UUID)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id         UUID;
  v_is_sole_owner  BOOLEAN;
BEGIN
  -- Só o próprio usuário autenticado pode chamar
  IF p_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Não autorizado';
  END IF;

  SELECT org_id INTO v_org_id FROM profiles WHERE id = p_user_id;
  IF v_org_id IS NULL THEN RAISE EXCEPTION 'Perfil não encontrado'; END IF;

  -- Verifica se é o único owner da org
  SELECT (COUNT(*) = 1) INTO v_is_sole_owner
    FROM profiles
    WHERE org_id = v_org_id AND role = 'owner';

  IF v_is_sole_owner THEN
    -- Apaga a org inteira — ON DELETE CASCADE cuida de todas as tabelas filhas
    DELETE FROM organizations WHERE id = v_org_id;
  ELSE
    -- Org tem outro owner: só remove este perfil
    DELETE FROM profiles WHERE id = p_user_id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'org_deleted', v_is_sole_owner);
END;
$$;

REVOKE ALL ON FUNCTION public.delete_operator_account(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_operator_account(UUID) TO authenticated;
