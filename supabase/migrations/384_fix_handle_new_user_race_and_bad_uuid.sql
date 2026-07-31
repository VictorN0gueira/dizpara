-- ─────────────────────────────────────────────────────────────────────────────
-- 384: handle_new_user — corrige race de slug e cast de UUID sem tratamento
--
-- PROBLEMA (Ultimate Code Review, achado 7.13 — MÉDIO):
--   1) Race de slug: o LOOP fazia "EXIT WHEN NOT EXISTS(slug=X)" e só DEPOIS
--      tentava o INSERT — clássico check-then-act. Dois signups simultâneos
--      com o mesmo nome de empresa podem ambos passar no NOT EXISTS antes de
--      qualquer um inserir; o segundo INSERT bate no UNIQUE de slug e lança
--      unique_violation, que aborta a transação inteira do trigger — e como
--      handle_new_user roda no mesmo INSERT em auth.users, o SIGNUP INTEIRO
--      falha com um erro de banco cru em vez de qualquer mensagem amigável.
--
--   2) (raw_user_meta_data->>'org_id')::uuid sem validação: se o metadata
--      trouxer um org_id malformado (string vazia, não-UUID), o cast lança
--      22P02 (invalid_text_representation) e mata o signup inteiro do mesmo
--      jeito — mesmo esse org_id sendo só usado pra checar convite (CASO 2)
--      e o fallback correto pra qualquer valor inválido já é "não é convite,
--      segue como signup normal" (CASO 3).
--
-- FIX:
--   1) INSERT dentro de um LOOP com EXCEPTION WHEN unique_violation — o bloco
--      EXCEPTION do PL/pgSQL cria um SAVEPOINT implícito, então a tentativa
--      falha isolada e o loop tenta o próximo sufixo, sem abortar a
--      transação externa. Resolve a race de verdade (a garantia de
--      unicidade agora vem do próprio índice único, não de uma checagem
--      prévia).
--   2) Cast de org_id envolvido em EXCEPTION WHEN invalid_text_representation
--      — trata org_id malformado exatamente como org_id ausente.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id      uuid;
  v_name        text;
  v_company     text;
  v_base_slug   text;
  v_slug        text;
  v_invite_role text;
  v_counter     int;
BEGIN
  v_name := coalesce(
    new.raw_user_meta_data->>'name',
    new.raw_user_meta_data->>'full_name',
    split_part(new.email, '@', 1)
  );

  -- ── CASO 1: Criação direta pelo admin (create-org-member) ─────────────────
  IF (new.raw_user_meta_data->>'_direct_creation') = 'true' THEN
    RETURN new;
  END IF;

  -- ── CASO 2: Usuário convidado via link (accept-invite) ───────────────────
  -- Fix 7.13 parte 2: org_id malformado no metadata (não-UUID) é tratado
  -- exatamente como org_id ausente, em vez de derrubar o signup inteiro.
  v_org_id := NULL;
  BEGIN
    v_org_id := (new.raw_user_meta_data->>'org_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    v_org_id := NULL;
  END;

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
      IF v_invite_role NOT IN ('admin', 'member') THEN
        v_invite_role := 'member';
      END IF;

      INSERT INTO public.profiles (id, org_id, name, role)
      VALUES (new.id, v_org_id, v_name, v_invite_role);
      RETURN new;
    END IF;

    v_org_id := NULL;
  END IF;

  -- ── CASO 3: Signup normal — cria nova org + profile + subscription ────────
  v_company := coalesce(
    new.raw_user_meta_data->>'company_name',
    split_part(new.email, '@', 1)
  );

  v_base_slug := trim(both '-' from
    lower(regexp_replace(v_company, '[^a-zA-Z0-9]+', '-', 'g'))
  );

  -- Fix 7.13 parte 1: INSERT dentro do loop com EXCEPTION WHEN unique_violation
  -- em vez de "checar antes de inserir" — elimina a janela de corrida entre
  -- dois signups concorrentes com o mesmo nome de empresa.
  v_slug    := v_base_slug;
  v_counter := 2;
  LOOP
    BEGIN
      INSERT INTO public.organizations (name, slug, plan, leads_limit)
      VALUES (v_company, v_slug, 'basico', 0)
      RETURNING id INTO v_org_id;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      v_slug    := v_base_slug || '-' || v_counter;
      v_counter := v_counter + 1;
    END;
  END LOOP;

  INSERT INTO public.profiles (id, org_id, name, role)
  VALUES (new.id, v_org_id, v_name, 'owner');

  INSERT INTO public.subscriptions (org_id, status, plan)
  VALUES (v_org_id, 'trialing', 'basico');

  RETURN new;
END;
$$;
