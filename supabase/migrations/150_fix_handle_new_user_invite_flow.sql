-- Migration 150: Corrigir handle_new_user para respeitar org_id do convite
--
-- BUG CRÍTICO:
-- Quando um usuário aceitava um convite via accept-invite, o trigger
-- handle_new_user ignorava o org_id e role passados no user_metadata e sempre
-- criava uma nova organização. O usuário convidado entrava como dono de uma org
-- vazia em vez de membro da org que o convidou.
--
-- CAUSA RAIZ:
-- handle_new_user nunca verificou new.raw_user_meta_data->>'org_id'.
-- Sempre executava o fluxo de "cadastro normal" (nova org + subscription).
--
-- FIX:
-- Se raw_user_meta_data->>'org_id' estiver presente → modo convidado:
--   - Cria profile na org existente com o role do metadata
--   - NÃO cria nova organização nem subscription
-- Se não estiver → modo cadastro normal (comportamento anterior preservado)

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id  uuid;
  v_role    text;
  v_name    text;
  v_company text;
  v_slug    text;
BEGIN
  v_name := coalesce(
    new.raw_user_meta_data->>'name',
    new.raw_user_meta_data->>'full_name',
    split_part(new.email, '@', 1)
  );

  -- Usuário convidado: org_id já vem no metadata (via accept-invite ou create-org-member)
  v_org_id := (new.raw_user_meta_data->>'org_id')::uuid;

  IF v_org_id IS NOT NULL THEN
    -- Apenas cria o profile na org existente — sem criar nova org nem subscription
    v_role := coalesce(new.raw_user_meta_data->>'role', 'member');

    -- Valida que o role é permitido antes de inserir
    IF v_role NOT IN ('owner', 'admin', 'member') THEN
      v_role := 'member';
    END IF;

    INSERT INTO public.profiles (id, org_id, name, role)
    VALUES (new.id, v_org_id, v_name, v_role);

  ELSE
    -- Cadastro normal: cria nova org + subscription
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
  END IF;

  RETURN new;
END;
$$;
