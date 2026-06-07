-- Migration 152: Correções de visibilidade para membros + favoritos por usuário
--
-- FIXES:
-- 1. email_configs: membros podem LER (SELECT), apenas admin/owner podem escrever
--    Bug: migration 143 criou política admin-only que impede vendedor de ver
--    conexões ao criar campanha ("Nenhuma opção disponível").
--
-- 2. leads: membros (vendedores) podem ver TODOS os leads da org
--    Bug: leads_member_access filtrava por assigned_to/created_by, mas a maioria
--    dos leads não tinha esses campos preenchidos → vendedor via lista vazia.
--
-- 3. lead_favorites: nova tabela para favoritos por usuário
--    Bug: is_favorite era coluna global na tabela leads — favoritar um lead
--    marcava para TODOS os usuários da org. Agora cada usuário tem sua lista.

-- ── 1. email_configs — leitura para membros ─────────────────────────────────

-- Remove política anterior (ALL restrito a admin)
DROP POLICY IF EXISTS email_config_admin_only ON public.email_configs;
DROP POLICY IF EXISTS email_config_isolation ON public.email_configs;

-- Admin/owner: CRUD completo
CREATE POLICY email_config_admin_write ON public.email_configs
  FOR ALL TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() = ANY (ARRAY['owner', 'admin'])
  )
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() = ANY (ARRAY['owner', 'admin'])
  );

-- Membro: somente leitura (para selecionar conta de email ao criar campanha)
CREATE POLICY email_config_member_read ON public.email_configs
  FOR SELECT TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() = 'member'
  );

-- ── 2. leads — visibilidade total para membros ───────────────────────────────

-- Remove políticas anteriores de membros
DROP POLICY IF EXISTS leads_member_access ON public.leads;

-- Membro: CRUD em todos os leads da org (sem restrição por assigned_to/created_by)
-- Visibilidade total é necessária para que o vendedor possa trabalhar com qualquer lead
CREATE POLICY leads_member_access ON public.leads
  FOR ALL TO authenticated
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() = 'member'
  )
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() = 'member'
  );

-- ── 3. lead_favorites — favoritos por usuário ────────────────────────────────

CREATE TABLE IF NOT EXISTS public.lead_favorites (
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  lead_id    uuid NOT NULL REFERENCES public.leads(id)  ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, lead_id)
);

ALTER TABLE public.lead_favorites ENABLE ROW LEVEL SECURITY;

-- Cada usuário só vê e gerencia seus próprios favoritos
CREATE POLICY lead_favorites_owner ON public.lead_favorites
  FOR ALL TO authenticated
  USING   (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- ── 4. toggle_lead_favorite — atualizado para usar lead_favorites ─────────────

CREATE OR REPLACE FUNCTION public.toggle_lead_favorite(p_lead_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_exists boolean;
BEGIN
  -- Verifica se o lead pertence à org do usuário
  IF NOT EXISTS (
    SELECT 1 FROM public.leads
    WHERE id = p_lead_id
      AND org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Lead not found or access denied' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.lead_favorites
    WHERE user_id = auth.uid() AND lead_id = p_lead_id
  ) INTO v_exists;

  IF v_exists THEN
    DELETE FROM public.lead_favorites
    WHERE user_id = auth.uid() AND lead_id = p_lead_id;
    RETURN false;
  ELSE
    INSERT INTO public.lead_favorites (user_id, lead_id)
    VALUES (auth.uid(), p_lead_id);
    RETURN true;
  END IF;
END;
$$;
