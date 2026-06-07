-- Migration 148: Limpeza automática de contas não confirmadas por e-mail
--
-- PROBLEMA:
-- Usuários que se cadastram mas não confirmam o e-mail em até 24 horas ficam
-- como "contas zumbis" — ocupam o slot de e-mail no Auth, bloqueando futuros
-- cadastros com o mesmo endereço, e poluem o painel admin com orgs vazias.
--
-- REGRA DE NEGÓCIO:
-- 1. Conta não confirmada após 24h → deletar usuário Auth + profile
-- 2. Se a org desse usuário não tem outros membros confirmados → deletar a org
-- 3. Contas criadas pelo admin via create-org-member já nascem confirmadas
--    (email_confirm=true) → nunca são afetadas por este cleanup
-- 4. Após deleção, o mesmo e-mail pode ser usado para um novo cadastro
--
-- SEGURANÇA:
-- - Função SECURITY DEFINER com search_path fixo
-- - Nunca deleta auth users com email_confirmed_at IS NOT NULL
-- - Nunca deleta org que tem outros membros confirmados (proteção multi-user)
-- - Nunca deleta perfis onde o user_id não bate com o auth user sendo deletado

-- ─────────────────────────────────────────────
-- 1. Função de limpeza
-- ─────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.cleanup_unconfirmed_users()
RETURNS integer   -- retorna o número de usuários deletados
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id        uuid;
  v_org_id         uuid;
  v_other_confirmed integer;
  v_deleted_count   integer := 0;
BEGIN
  FOR v_user_id IN
    SELECT id
    FROM auth.users
    WHERE email_confirmed_at IS NULL          -- nunca confirmou
      AND created_at < NOW() - INTERVAL '24 hours'  -- conta mais antiga que 24h
    ORDER BY created_at
    LIMIT 500   -- teto por execução para não bloquear o banco
  LOOP
    -- Busca a org do usuário (pode não ter profile se cadastro falhou no meio)
    SELECT p.org_id INTO v_org_id
    FROM public.profiles p
    WHERE p.id = v_user_id;

    IF v_org_id IS NOT NULL THEN
      -- Conta quantos outros membros confirmados existem na mesma org
      SELECT COUNT(*) INTO v_other_confirmed
      FROM public.profiles p2
      INNER JOIN auth.users u2 ON u2.id = p2.id
      WHERE p2.org_id = v_org_id
        AND p2.id    != v_user_id
        AND u2.email_confirmed_at IS NOT NULL;  -- apenas confirmados

      -- Se a org ficaria orphan (zero confirmados), deleta a org
      -- A exclusão em cascata cuida de subscriptions, leads, etc.
      IF v_other_confirmed = 0 THEN
        DELETE FROM public.organizations WHERE id = v_org_id;
      END IF;

      -- Remove o profile antes de deletar o auth user
      -- (FK profiles.id → auth.users.id pode travar a deleção)
      DELETE FROM public.profiles WHERE id = v_user_id;
    END IF;

    -- Deleta o usuário do Supabase Auth
    -- Nota: auth.users é acessível apenas via SECURITY DEFINER com search_path correto
    DELETE FROM auth.users WHERE id = v_user_id;

    v_deleted_count := v_deleted_count + 1;
  END LOOP;

  RETURN v_deleted_count;
END;
$$;

-- Apenas service_role e superuser podem chamar esta função diretamente
REVOKE EXECUTE ON FUNCTION public.cleanup_unconfirmed_users() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.cleanup_unconfirmed_users() TO service_role;

-- ─────────────────────────────────────────────
-- 2. Agendar via pg_cron (executa a cada hora)
-- ─────────────────────────────────────────────
-- pg_cron é habilitado por padrão nos projetos Supabase (extension "pg_cron").
-- Se não estiver disponível, este bloco falha silenciosamente.

DO $$
BEGIN
  -- Remove agendamento anterior se existir (idempotência)
  IF EXISTS (
    SELECT 1 FROM cron.job WHERE jobname = 'cleanup-unconfirmed-users'
  ) THEN
    PERFORM cron.unschedule('cleanup-unconfirmed-users');
  END IF;

  -- Agenda: toda hora, no minuto 15 (evita concorrência com outros crons do sistema)
  PERFORM cron.schedule(
    'cleanup-unconfirmed-users',
    '15 * * * *',
    'SELECT public.cleanup_unconfirmed_users()'
  );

  RAISE NOTICE 'Cron cleanup-unconfirmed-users agendado com sucesso';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron não disponível (%) — cleanup deve ser chamado manualmente', SQLERRM;
END;
$$;

-- ─────────────────────────────────────────────
-- 3. Execução imediata: limpa as contas antigas de auditoria
-- ─────────────────────────────────────────────
-- Roda uma vez durante a migration para limpar as orgs de teste acumuladas.
-- Só afeta contas não confirmadas com mais de 24h — contas legítimas ficam intactas.

SELECT public.cleanup_unconfirmed_users();
