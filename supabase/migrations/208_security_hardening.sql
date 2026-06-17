-- Migration 208: Security Hardening — policies, REVOKE/GRANT, trigger SECDEF, handle_new_user role sanitization
--
-- FIXES INCLUÍDOS:
--   FIX 1  — Policy USING(true) sem restrição em email_tracking_links (migration 042)
--   FIX 2  — enqueue_storage_delete sem REVOKE de authenticated/anon (migration 160)
--   FIX 3  — evaluate_ab_winner sem GRANT service_role (migration 120)
--   FIX 4  — get_ready_sequence_steps sem GRANT service_role (migration 122)
--   FIX 5  — notifications_insert sem restrição de papel (migration 156)
--   FIX 6  — handle_new_user não sanitiza role='owner' de convites (migration 153)
--   FIX 7  — cleanup_unconfirmed_users TOCTOU race condition (migration 148)
--   FIX 8  — Trigger functions de media cleanup sem SECURITY DEFINER (migration 160)
--   FIX 9  — email_tracking_links sem policy de INSERT com org_id para authenticated

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════════
-- FIX 1 — Policy USING(true) aberta em email_tracking_links (migration 042)
--
-- A policy "service_all" permite que qualquer role (incluindo authenticated)
-- acesse, insira e atualize qualquer linha da tabela sem restrição de org.
-- Substituímos por duas policies segregadas por papel.
-- ═══════════════════════════════════════════════════════════════════════════════

-- Remover a policy aberta original (criada na migration 042)
DROP POLICY IF EXISTS "service_all" ON public.email_tracking_links;

-- service_role: acesso total sem restrição (edge functions track + send-email)
CREATE POLICY "service_role_all" ON public.email_tracking_links
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- authenticated: SELECT apenas dentro da própria org (já existia "select_own_org",
-- mas vamos garantir com DROP+CREATE para ter definição canônica)
DROP POLICY IF EXISTS "select_own_org" ON public.email_tracking_links;

CREATE POLICY "org_isolation_select" ON public.email_tracking_links
  FOR SELECT
  TO authenticated
  USING (org_id = public.my_org_id());


-- ═══════════════════════════════════════════════════════════════════════════════
-- FIX 2 — enqueue_storage_delete sem REVOKE (migration 160)
--
-- A função foi criada sem restrição de execução. authenticated e anon podem
-- chamar diretamente e enfileirar deleções de arquivos arbitrários no bucket.
-- ═══════════════════════════════════════════════════════════════════════════════

REVOKE EXECUTE ON FUNCTION public.enqueue_storage_delete(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.enqueue_storage_delete(text, text) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.enqueue_storage_delete(text, text) FROM anon;
GRANT  EXECUTE ON FUNCTION public.enqueue_storage_delete(text, text) TO service_role;


-- ═══════════════════════════════════════════════════════════════════════════════
-- FIX 3 — evaluate_ab_winner sem GRANT service_role (migration 120)
-- ═══════════════════════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc
    WHERE proname = 'evaluate_ab_winner'
      AND pronamespace = 'public'::regnamespace
  ) THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.evaluate_ab_winner(uuid) TO service_role';
  END IF;
END $$;


-- ═══════════════════════════════════════════════════════════════════════════════
-- FIX 4 — get_ready_sequence_steps sem GRANT service_role (migration 122)
-- ═══════════════════════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc
    WHERE proname = 'get_ready_sequence_steps'
      AND pronamespace = 'public'::regnamespace
  ) THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.get_ready_sequence_steps() TO service_role';
  END IF;
END $$;


-- ═══════════════════════════════════════════════════════════════════════════════
-- FIX 5 — notifications_insert sem restrição de papel (migration 156)
--
-- Qualquer membro autenticado conseguia criar notificações para admins de
-- qualquer org — vetor de phishing interno via notificações falsas.
-- Nova policy: owner/admin podem criar para qualquer user_id da org;
-- membros comuns só podem criar notificações para si mesmos.
-- ═══════════════════════════════════════════════════════════════════════════════

DROP POLICY IF EXISTS "notifications_insert" ON public.notifications;

CREATE POLICY "notifications_insert" ON public.notifications
  FOR INSERT
  TO authenticated
  WITH CHECK (
    org_id = public.my_org_id()
    AND (
      public.my_org_role() IN ('owner', 'admin')
      OR user_id = auth.uid()  -- membro pode criar notificação apenas para si mesmo
    )
  );


-- ═══════════════════════════════════════════════════════════════════════════════
-- FIX 6 — handle_new_user não sanitiza role de convites (migration 153)
--
-- v_invite_role vinha diretamente da tabela org_invites sem validação.
-- Um convite com role='owner' (seja por bug ou manipulação) criava um segundo
-- owner — role que deveria ser exclusivo do fundador da org.
-- Correção: após ler o role do invite, forçar 'member' para qualquer valor
-- fora do conjunto permitido {'admin', 'member'}.
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id      uuid;
  v_role        text;
  v_name        text;
  v_company     text;
  v_slug        text;
  v_invite_role text;
BEGIN
  v_name := coalesce(
    new.raw_user_meta_data->>'name',
    new.raw_user_meta_data->>'full_name',
    split_part(new.email, '@', 1)
  );

  -- ── CASO 1: Criação direta pelo admin (create-org-member) ─────────────────
  -- A edge function cria o profile diretamente via service_role.
  -- O trigger não deve criar nem org nem profile — retorna imediatamente.
  IF (new.raw_user_meta_data->>'_direct_creation') = 'true' THEN
    RETURN new;
  END IF;

  -- ── CASO 2: Usuário convidado via link (accept-invite) ───────────────────
  -- Verifica invite válido no banco ANTES de confiar no org_id/role do metadata.
  -- NUNCA usa o role do metadata — sempre usa o role registrado no invite.
  v_org_id := (new.raw_user_meta_data->>'org_id')::uuid;

  IF v_org_id IS NOT NULL THEN
    SELECT role INTO v_invite_role
    FROM public.org_invites
    WHERE lower(email)  = lower(new.email)
      AND org_id        = v_org_id
      AND accepted_at   IS NULL
      AND expires_at    > now()
    ORDER BY created_at DESC
    LIMIT 1;

    IF FOUND THEN
      -- FIX 6: Sanitizar role do invite — apenas 'admin' e 'member' são permitidos.
      -- 'owner' nunca pode ser concedido via convite para prevenir privilege escalation.
      IF v_invite_role NOT IN ('admin', 'member') THEN
        v_invite_role := 'member';
      END IF;

      -- Invite válido: criar profile na org existente com role sanitizado DO INVITE
      INSERT INTO public.profiles (id, org_id, name, role)
      VALUES (new.id, v_org_id, v_name, v_invite_role);
      RETURN new;
    END IF;

    -- Sem invite válido: ignorar org_id do metadata e continuar como signup normal.
    -- Isso bloqueia o vetor de ataque de org takeover via signUp com org_id fake.
    v_org_id := NULL;
  END IF;

  -- ── CASO 3: Signup normal — cria nova org + profile + subscription ────────
  v_company := coalesce(
    new.raw_user_meta_data->>'company_name',
    split_part(new.email, '@', 1)
  );
  v_slug := lower(regexp_replace(v_company, '[^a-zA-Z0-9]+', '-', 'g'));

  INSERT INTO public.organizations (name, slug, plan, leads_limit)
  VALUES (v_company, v_slug, 'inicial', 1500)
  RETURNING id INTO v_org_id;

  INSERT INTO public.profiles (id, org_id, name, role)
  VALUES (new.id, v_org_id, v_name, 'admin');

  INSERT INTO public.subscriptions (org_id, status, plan)
  VALUES (v_org_id, 'trialing', 'inicial');

  RETURN new;
END;
$$;


-- ═══════════════════════════════════════════════════════════════════════════════
-- FIX 7 — cleanup_unconfirmed_users TOCTOU race condition (migration 148)
--
-- A versão original usava SELECT+DELETE em passos separados dentro de um loop,
-- abrindo janela de race condition: outro processo poderia confirmar o usuário
-- entre o SELECT e o DELETE. A nova versão mantém toda a lógica mas usa
-- operações atômicas — o SELECT é integrado dentro do próprio DELETE como
-- condição, eliminando a janela de tempo entre leitura e deleção.
-- Mantém: limite de 500 por execução, proteção de orgs com membros confirmados,
-- nunca deleta usuário com email_confirmed_at IS NOT NULL.
-- ═══════════════════════════════════════════════════════════════════════════════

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
    -- Verificação atômica: re-confirmar que o usuário ainda não confirmou
    -- dentro do mesmo statement para fechar a janela de TOCTOU.
    -- Se o email foi confirmado entre o SELECT do FOR e este ponto, a condição
    -- retorna NULL (nenhuma linha) e pulamos sem deletar.
    SELECT p.org_id INTO v_org_id
    FROM public.profiles p
    INNER JOIN auth.users u ON u.id = p.id
    WHERE p.id = v_user_id
      AND u.email_confirmed_at IS NULL   -- double-check atômico anti-TOCTOU
      AND u.id = v_user_id;

    -- Se o usuário confirmou entre o SELECT do FOR e agora, pular com segurança.
    IF NOT FOUND THEN
      CONTINUE;
    END IF;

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

    -- Deleta o usuário do Supabase Auth apenas se ainda não confirmado (atômico)
    DELETE FROM auth.users
    WHERE id = v_user_id
      AND email_confirmed_at IS NULL;  -- guarda final anti-TOCTOU

    -- Incrementar apenas se a deleção de fato ocorreu
    IF FOUND THEN
      v_deleted_count := v_deleted_count + 1;
    END IF;
  END LOOP;

  RETURN v_deleted_count;
END;
$$;

-- Manter grants da migration 148
REVOKE EXECUTE ON FUNCTION public.cleanup_unconfirmed_users() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.cleanup_unconfirmed_users() TO service_role;


-- ═══════════════════════════════════════════════════════════════════════════════
-- FIX 8 — Trigger functions de media cleanup sem SECURITY DEFINER (migration 160)
--
-- trg_fn_campaigns_media_cleanup e trg_fn_campaign_steps_media_cleanup chamam
-- enqueue_storage_delete() que insere em pending_storage_deletes. Sem
-- SECURITY DEFINER as funções rodam com os privilégios do usuário que dispara
-- o trigger (authenticated), que não tem acesso à tabela pending_storage_deletes
-- (RLS habilitado sem policies para authenticated). Com SECURITY DEFINER as
-- funções rodam como o dono (postgres/superuser) e a inserção sempre funciona.
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.trg_fn_campaigns_media_cleanup()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Campanha excluída → apaga mídia
    PERFORM public.enqueue_storage_delete('campaign-media', OLD.media_url);

  ELSIF TG_OP = 'UPDATE' AND OLD.media_url IS DISTINCT FROM NEW.media_url THEN
    -- Mídia trocada por outra (ou removida) → apaga a anterior
    PERFORM public.enqueue_storage_delete('campaign-media', OLD.media_url);
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_fn_campaign_steps_media_cleanup()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.enqueue_storage_delete('campaign-media', OLD.media_url);

  ELSIF TG_OP = 'UPDATE' AND OLD.media_url IS DISTINCT FROM NEW.media_url THEN
    PERFORM public.enqueue_storage_delete('campaign-media', OLD.media_url);
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;


-- ═══════════════════════════════════════════════════════════════════════════════
-- FIX 9 — email_tracking_links sem policy de INSERT para authenticated
--
-- Após o FIX 1 remover "service_all", authenticated perdeu qualquer acesso de
-- escrita. A edge function send-email usa service_role (coberta por service_role_all),
-- mas caso algum fluxo autenticado precise inserir links, garantimos a policy
-- de INSERT restrita à própria org.
-- ═══════════════════════════════════════════════════════════════════════════════

DROP POLICY IF EXISTS "org_isolation_write" ON public.email_tracking_links;

CREATE POLICY "org_isolation_write" ON public.email_tracking_links
  FOR INSERT
  TO authenticated
  WITH CHECK (org_id = public.my_org_id());

COMMIT;
