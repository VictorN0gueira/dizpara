-- ═══════════════════════════════════════════════════════════════════════════════
-- FIX — handle_new_user criava leads_limit=1500 (erro de migration 235)
--
-- Novo comportamento: usuário recém-cadastrado não tem plano ativo.
-- Ele deve assinar pelo /billing antes de usar a plataforma (needsPlan=true).
-- Enquanto aguarda a primeira assinatura:
--   - organizations.leads_limit = 0  (sem cota — não tem plano ativo)
--   - organizations.plan = 'basico'  (mantido como sentinel NOT NULL; indica o
--                                     tier base que será ativado ao assinar)
--   - subscriptions.status = 'trialing', stripe_subscription_id IS NULL
--     → isAwaitingFirstSubscription=true no frontend
--
-- Quando o usuário assinar, o webhook stripe-webhook atualiza plan e leads_limit
-- de acordo com o price comprado.
--
-- Backfill: corrige orgs em trialing sem Stripe que ainda estão com o valor errado.
-- ═══════════════════════════════════════════════════════════════════════════════

-- 1. Redefine handle_new_user com leads_limit=0 para novos usuários sem plano ativo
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
  v_slug := lower(regexp_replace(v_company, '[^a-zA-Z0-9]+', '-', 'g'));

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


-- 2. Backfill: corrige orgs em trialing sem Stripe que estão com leads_limit incorreto
--    (qualquer valor > 0 que foi herdado das migrations anteriores com bug)
UPDATE public.organizations o
SET    leads_limit = 0
FROM   public.subscriptions s
WHERE  s.org_id = o.id
  AND  s.status = 'trialing'
  AND  s.stripe_subscription_id IS NULL
  AND  o.leads_limit > 0;
