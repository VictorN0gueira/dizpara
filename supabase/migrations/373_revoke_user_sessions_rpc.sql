-- Ultimate Code Review — Fase 5.8 (ALTO): reset de senha pelo superadmin era
-- um takeover silencioso.
--
-- resetUserPassword (admin-actions) trocava a senha do usuário sem: (a)
-- exigir motivo, (b) notificar o titular, (c) revogar sessões existentes.
-- Um superadmin comprometido/mal-intencionado podia trocar a senha de
-- QUALQUER conta e a vítima só descobriria quando a senha antiga parasse de
-- funcionar — e mesmo assim, qualquer sessão JÁ ABERTA (refresh token válido)
-- continuava funcionando normalmente, dando ao atacante acesso simultâneo
-- sem nunca derrubar a vítima.
--
-- supabase-js Admin API não expõe "invalidar todas as sessões de um user_id"
-- diretamente (só signOut(jwt), que exige o próprio token da sessão) — mas
-- como este é self-hosted, temos acesso direto ao schema auth. Apaga
-- auth.sessions (o GoTrue rejeita refresh tokens cuja sessão não existe mais)
-- e marca auth.refresh_tokens como revoked, como defesa em profundidade caso
-- alguma verificação leia o campo diretamente.

CREATE OR REPLACE FUNCTION public.revoke_user_sessions(p_user_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = auth, public
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  UPDATE auth.refresh_tokens SET revoked = true, updated_at = NOW()
    WHERE user_id = p_user_id AND revoked = false;

  DELETE FROM auth.sessions WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_user_sessions(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_user_sessions(UUID) TO service_role;
