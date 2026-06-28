-- ═══════════════════════════════════════════════════════════════════════════════
-- FIX — handle_new_user usava o prefixo do e-mail como nome da empresa
--
-- Causa raiz: a Edge Function auth-signup enviava o campo como `company` no
-- metadata do Supabase Auth, mas o trigger lia `company_name`. O fallback
-- split_part(email, '@', 1) era sempre acionado.
--
-- Correção: a Edge Function agora envia `company_name` (alinhado ao trigger).
-- Esta migration apenas atualiza o trigger para garantir slug único quando
-- já existe outra org com o mesmo nome (adiciona sufixo -2, -3, etc.).
-- ═══════════════════════════════════════════════════════════════════════════════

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
      -- Sanitizar role do invite — apenas 'admin' e 'member' são permitidos.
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
  -- Novo usuário NÃO tem plano ativo. leads_limit=0 até que assine pelo /billing.
  -- O webhook stripe-webhook atualiza plan e leads_limit quando o pagamento confirmar.
  v_company := coalesce(
    new.raw_user_meta_data->>'company_name',
    split_part(new.email, '@', 1)
  );

  -- Gerar slug base: apenas alfanuméricos + hífens, sem hífens no início/fim
  v_base_slug := trim(both '-' from
    lower(regexp_replace(v_company, '[^a-zA-Z0-9]+', '-', 'g'))
  );

  -- Garantir slug único: tentar base, depois base-2, base-3, ...
  v_slug    := v_base_slug;
  v_counter := 2;
  LOOP
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.organizations WHERE slug = v_slug);
    v_slug    := v_base_slug || '-' || v_counter;
    v_counter := v_counter + 1;
  END LOOP;

  INSERT INTO public.organizations (name, slug, plan, leads_limit)
  VALUES (v_company, v_slug, 'basico', 0)
  RETURNING id INTO v_org_id;

  INSERT INTO public.profiles (id, org_id, name, role)
  VALUES (new.id, v_org_id, v_name, 'admin');

  INSERT INTO public.subscriptions (org_id, status, plan)
  VALUES (v_org_id, 'trialing', 'basico');

  RETURN new;
END;
$$;
