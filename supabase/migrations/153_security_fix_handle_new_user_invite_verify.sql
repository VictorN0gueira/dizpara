-- Migration 153: Correção crítica de segurança — handle_new_user
--
-- ══════════════════════════════════════════════════════════════════════════════
-- VULNERABILIDADE CRÍTICA 1 — Org Takeover via signUp com org_id no metadata
-- ══════════════════════════════════════════════════════════════════════════════
--
-- O trigger handle_new_user (migration 150) confiava cegamente no org_id e role
-- passados em raw_user_meta_data. Qualquer usuário que chamasse:
--
--   supabase.auth.signUp({
--     email: 'hacker@evil.com',
--     password: '...',
--     options: { data: { org_id: '<uuid-da-org-alvo>', role: 'owner' } }
--   })
--
-- …teria um profile criado com role='owner' na org alvo, sem nenhuma verificação
-- de convite. Isso permitia takeover completo de qualquer organização.
--
-- FIX: O trigger agora verifica org_invites antes de confiar no org_id/role.
--      O role vem sempre do invite (não do metadata) — previne escalada de papel.
--
-- ══════════════════════════════════════════════════════════════════════════════
-- BUG CRÍTICO 2 — create-org-member sempre retorna 500 + orgs órfãs
-- ══════════════════════════════════════════════════════════════════════════════
--
-- create-org-member criava usuários SEM org_id no metadata. O trigger entrava no
-- fluxo de "signup normal" e criava nova org + profile para o usuário. Quando a
-- edge function tentava inserir o profile correto, recebia erro de PK duplicada.
-- A edge function deletava o usuário (rollback), mas a org e a subscription
-- criadas pelo trigger ficavam orphaned no banco para sempre.
--
-- FIX: create-org-member agora inclui _direct_creation:true no metadata.
--      O trigger detecta esse flag e retorna sem criar nada — a edge function
--      cria o profile diretamente via service_role.
--
-- ══════════════════════════════════════════════════════════════════════════════
-- FLUXOS APÓS O FIX
-- ══════════════════════════════════════════════════════════════════════════════
--
-- CASO 1: create-org-member (criação direta pelo admin)
--   metadata: { name, _direct_creation: true }
--   trigger: detecta _direct_creation → RETURN new (sem criar nada)
--   edge fn: cria profile via service_role → OK ✓
--
-- CASO 2: accept-invite (convite por link)
--   metadata: { name, org_id, role }
--   trigger: detecta org_id → verifica org_invites para este email + org_id
--     → invite válido encontrado → cria profile com role DO INVITE (não do metadata)
--     → sem invite válido → ignora org_id → trata como signup normal
--
-- CASO 3: signup normal (novo usuário sem convite)
--   metadata: { name } (sem org_id, sem _direct_creation)
--   trigger: cria nova org + profile (owner) + subscription → OK ✓
--
-- CASO 4: atacante tenta org_id bypass
--   metadata: { name, org_id: '<alvo>', role: 'owner' }
--   trigger: verifica org_invites → sem invite válido → trata como signup normal
--   resultado: usuário cria nova org própria (não entra na org alvo) ✓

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
      -- Invite válido: criar profile na org existente com role DO INVITE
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

-- ── Cleanup: remove orgs órfãs criadas pelo bug do create-org-member ─────────
-- Orgs com 0 profiles são sempre órfãs (o trigger sempre cria 1 profile por org).
-- Restrição: criadas nos últimos 90 dias em plano 'inicial' (plano padrão do trigger).
-- As subscriptions associadas são deletadas por CASCADE (ON DELETE CASCADE em subscriptions).
DELETE FROM public.organizations o
WHERE NOT EXISTS (
  SELECT 1 FROM public.profiles p WHERE p.org_id = o.id
)
AND o.created_at > now() - interval '90 days'
AND o.plan = 'inicial';
