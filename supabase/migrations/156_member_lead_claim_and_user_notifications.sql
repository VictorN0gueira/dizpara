-- Migration 156: permissão de auto-atribuição para membros + notificações por usuário
--
-- ══════════════════════════════════════════════════════════════════════════════
-- FIX 1 — trigger prevent_member_reassignment bloqueia auto-atribuição
-- ══════════════════════════════════════════════════════════════════════════════
--
-- A regra de negócio correta é:
--   • Admin/owner: pode atribuir qualquer lead a qualquer membro da org
--   • Vendedor (member): só pode pegar leads sem dono para si mesmo
--
-- A versão anterior bloqueava QUALQUER mudança de assigned_to por membros,
-- impedindo até a auto-atribuição de leads livres.

CREATE OR REPLACE FUNCTION public.prevent_member_reassignment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
BEGIN
  IF NEW.assigned_to IS NOT DISTINCT FROM OLD.assigned_to THEN
    RETURN NEW;
  END IF;

  IF current_setting('role') = 'service_role' THEN
    IF NEW.assigned_to IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = NEW.assigned_to AND org_id = NEW.org_id
      ) THEN
        RAISE EXCEPTION 'assigned_to deve pertencer à mesma organização do lead'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();

  IF v_role = 'member' THEN
    -- Vendedores só podem pegar leads sem dono para si mesmos
    IF OLD.assigned_to IS NULL AND NEW.assigned_to = auth.uid() THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Vendedores só podem pegar leads sem atribuição para si mesmos.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Admin/owner: validar que o novo assigned_to pertence à mesma org
  IF NEW.assigned_to IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = NEW.assigned_to AND org_id = NEW.org_id
    ) THEN
      RAISE EXCEPTION 'O usuário designado não pertence à organização deste lead'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ══════════════════════════════════════════════════════════════════════════════
-- FIX 2 — notificações são sempre broadcast para toda a org
-- ══════════════════════════════════════════════════════════════════════════════
--
-- Adicionar user_id (nullable) para notificações direcionadas a um usuário
-- específico. NULL = visível para toda a org (comportamento atual preservado).

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS notifications_user_id_idx
  ON public.notifications(user_id)
  WHERE user_id IS NOT NULL;

-- Atualizar política RLS: usuário vê notificações da org SEM user_id (broadcast)
-- OU com user_id = seu próprio id
DROP POLICY IF EXISTS "isolamento_org" ON public.notifications;

CREATE POLICY "notifications_select" ON public.notifications
  FOR SELECT USING (
    org_id = public.my_org_id()
    AND (user_id IS NULL OR user_id = auth.uid())
  );

CREATE POLICY "notifications_insert" ON public.notifications
  FOR INSERT WITH CHECK (org_id = public.my_org_id());

CREATE POLICY "notifications_update" ON public.notifications
  FOR UPDATE USING (
    org_id = public.my_org_id()
    AND (user_id IS NULL OR user_id = auth.uid())
  );

CREATE POLICY "notifications_delete" ON public.notifications
  FOR DELETE USING (
    org_id = public.my_org_id()
    AND (user_id IS NULL OR user_id = auth.uid())
  );

-- ══════════════════════════════════════════════════════════════════════════════
-- FIX 3 — notificar usuário ao receber um lead atribuído por outra pessoa
-- ══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.notify_lead_assignment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lead_name    text;
  v_assigner_name text;
BEGIN
  -- Só dispara quando assigned_to muda para um valor não-nulo
  IF NEW.assigned_to IS NULL THEN RETURN NEW; END IF;
  IF NEW.assigned_to IS NOT DISTINCT FROM OLD.assigned_to THEN RETURN NEW; END IF;

  -- Não notifica quando a pessoa se auto-atribui
  IF NEW.assigned_to = auth.uid() THEN RETURN NEW; END IF;

  v_lead_name := COALESCE(NEW.name, 'Lead');
  SELECT name INTO v_assigner_name FROM public.profiles WHERE id = auth.uid();

  INSERT INTO public.notifications (org_id, user_id, type, title, body, link, metadata)
  VALUES (
    NEW.org_id,
    NEW.assigned_to,
    'info',
    'Lead atribuído a você',
    COALESCE(v_assigner_name, 'Alguém') || ' atribuiu "' || v_lead_name || '" para você.',
    '/leads',
    jsonb_build_object('lead_id', NEW.id, 'lead_name', v_lead_name)
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_lead_assignment ON public.leads;
CREATE TRIGGER trg_notify_lead_assignment
  AFTER UPDATE ON public.leads
  FOR EACH ROW
  WHEN (
    NEW.assigned_to IS DISTINCT FROM OLD.assigned_to
    AND NEW.assigned_to IS NOT NULL
  )
  EXECUTE FUNCTION public.notify_lead_assignment();
