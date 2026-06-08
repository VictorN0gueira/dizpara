-- Migration 154: Correções de segurança — smtp_password, assigned_to, created_by
--
-- ══════════════════════════════════════════════════════════════════════════════
-- FIX 1 — smtp_password exposto para membros via SELECT *
-- ══════════════════════════════════════════════════════════════════════════════
--
-- Migration 152 criou política email_config_member_read (FOR SELECT) sem
-- restrição de colunas. Membros fazendo SELECT * em email_configs recebiam
-- smtp_password em plaintext — podendo roubar credenciais SMTP da organização.
--
-- Tanto Connections.tsx quanto CampaignCreateModal.tsx usavam select('*'),
-- enviando senhas para o bundle JS em memória do browser de qualquer vendedor.
--
-- FIX: REVOKE SELECT(smtp_password) de 'authenticated'. Funções que precisam
-- da senha (send-email, test-smtp) usam service_role — não são afetadas.
-- A coluna ainda pode ser escrita (INSERT/UPDATE) por admins via REST.

REVOKE SELECT (smtp_password) ON TABLE public.email_configs FROM authenticated;

-- ══════════════════════════════════════════════════════════════════════════════
-- FIX 2 — assigned_to não valida se pertence à mesma org
-- ══════════════════════════════════════════════════════════════════════════════
--
-- O trigger prevent_member_reassignment (migration 140) bloqueava MEMBROS de
-- alterar assigned_to, mas não validava se o novo assigned_to pertence à mesma
-- org do lead. Um admin poderia atribuir (acidentalmente ou maliciosamente) um
-- lead a um usuário de outra organização.
--
-- FIX: Adicionar validação de org no trigger para todos os roles.

CREATE OR REPLACE FUNCTION public.prevent_member_reassignment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
BEGIN
  -- Só bloqueia se o assigned_to realmente mudou
  IF NEW.assigned_to IS NOT DISTINCT FROM OLD.assigned_to THEN
    RETURN NEW;
  END IF;

  -- service_role (edge functions, triggers internos) pode sempre reatribuir
  IF current_setting('role') = 'service_role' THEN
    -- Mesmo service_role não pode atribuir para usuário de outra org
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

  -- Membros não podem reatribuir leads
  IF v_role = 'member' THEN
    RAISE EXCEPTION 'Vendedores não podem reatribuir leads. Solicite a um administrador.'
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
-- FIX 3 — created_by em leads pode ser alterado após criação
-- ══════════════════════════════════════════════════════════════════════════════
--
-- Sem proteção, qualquer UPDATE podia zerar ou trocar o created_by de um lead,
-- apagando a trilha de auditoria de quem capturou/criou o lead.
--
-- FIX: Trigger que impede alteração de created_by uma vez que foi definido.
-- service_role pode alterar (para correções internas de dados).

CREATE OR REPLACE FUNCTION public.prevent_created_by_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Permite service_role corrigir dados internamente
  IF current_setting('role') = 'service_role' THEN
    RETURN NEW;
  END IF;

  -- Se created_by já estava definido e está sendo alterado, bloqueia
  IF OLD.created_by IS NOT NULL AND NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'created_by não pode ser alterado após a criação do lead'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_created_by_change ON public.leads;
CREATE TRIGGER trg_prevent_created_by_change
  BEFORE UPDATE ON public.leads
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_created_by_change();
