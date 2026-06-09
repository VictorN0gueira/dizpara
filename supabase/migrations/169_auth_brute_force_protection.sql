-- Migration 169: Proteção de Brute Force no login
--
-- Problema: supabase.auth.signInWithPassword() não tinha limite de tentativas falhadas.
-- Um atacante com múltiplos IPs podia testar senhas indefinidamente contra qualquer email.
--
-- Solução: tabela de falhas de login com:
--   - Lockout por email: 5 falhas em 15 min → bloqueia por 15 min
--   - Limit por IP: 15 falhas em 5 min → bloqueia por 5 min
-- Emails são hasheados (SHA-256) — a tabela não armazena PII.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. TABELA DE TENTATIVAS FALHADAS
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.auth_failed_attempts (
  id          BIGSERIAL    PRIMARY KEY,
  email_hash  TEXT         NOT NULL,
  ip_address  TEXT         NOT NULL,
  failed_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Sem policy = default-deny (RLS habilitada, apenas service_role acessa)
ALTER TABLE public.auth_failed_attempts ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_auth_failed_email_hash_time
  ON public.auth_failed_attempts(email_hash, failed_at);

CREATE INDEX IF NOT EXISTS idx_auth_failed_ip_time
  ON public.auth_failed_attempts(ip_address, failed_at);

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. check_login_allowed(email, ip) — verifica se login está permitido
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.check_login_allowed(p_email TEXT, p_ip TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email_hash   TEXT;
  v_email_fails  INT;
  v_ip_fails     INT;
BEGIN
  v_email_hash := encode(sha256(lower(p_email)::bytea), 'hex');

  -- Falhas por email nos últimos 15 minutos (lockout de conta)
  SELECT COUNT(*) INTO v_email_fails
  FROM public.auth_failed_attempts
  WHERE email_hash = v_email_hash
    AND failed_at > NOW() - INTERVAL '15 minutes';

  -- Falhas por IP nos últimos 5 minutos (flood de IPs quentes)
  SELECT COUNT(*) INTO v_ip_fails
  FROM public.auth_failed_attempts
  WHERE ip_address = p_ip
    AND failed_at > NOW() - INTERVAL '5 minutes';

  -- Bloqueia se: 5+ falhas no mesmo email OU 15+ falhas do mesmo IP
  RETURN v_email_fails < 5 AND v_ip_fails < 15;
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. record_failed_login(email, ip) — registra tentativa falhada
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.record_failed_login(p_email TEXT, p_ip TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.auth_failed_attempts (email_hash, ip_address)
  VALUES (encode(sha256(lower(p_email)::bytea), 'hex'), p_ip);
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. clear_failed_logins(email) — limpa tentativas após login bem-sucedido
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.clear_failed_logins(p_email TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.auth_failed_attempts
  WHERE email_hash = encode(sha256(lower(p_email)::bytea), 'hex');
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. PERMISSÕES — apenas service_role (Edge Functions)
-- ─────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.check_login_allowed(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_failed_login(TEXT, TEXT)  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.clear_failed_logins(TEXT)        FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.check_login_allowed(TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_failed_login(TEXT, TEXT)  TO service_role;
GRANT EXECUTE ON FUNCTION public.clear_failed_logins(TEXT)        TO service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. CLEANUP AUTOMÁTICO — mantém apenas a última hora (janela de lockout máxima)
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  PERFORM cron.unschedule('dizpara-auth-failed-cleanup');
EXCEPTION WHEN OTHERS THEN NULL;
END;
$$;

SELECT cron.schedule(
  'dizpara-auth-failed-cleanup',
  '*/30 * * * *',
  $$ DELETE FROM public.auth_failed_attempts WHERE failed_at < NOW() - INTERVAL '1 hour'; $$
);
