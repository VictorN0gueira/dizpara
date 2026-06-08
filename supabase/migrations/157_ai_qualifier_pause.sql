-- ─────────────────────────────────────────────────────────────────────────────
-- 157: Pausa da Qualificação por IA pelo admin
--
-- Admin pode pausar/retomar o agente qualificador da própria org.
-- Quando pausado:
--   • O trigger de sistema é ignorado pelo trigger-processor (não executa)
--   • Nenhum token da quota semanal é consumido
--   • A quota semanal continua resetando toda segunda-feira, independente
--     do estado de pausa (tokens não acumulam — mesmo parado a semana zera)
--
-- Segurança:
--   • paused_by_admin é alterado APENAS via RPC set_system_trigger_paused
--   • A RPC valida que o chamador é admin/owner da mesma org do trigger
--   • A RLS existente já bloqueia UPDATE direto em triggers is_system
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Coluna de pausa
ALTER TABLE public.triggers
  ADD COLUMN IF NOT EXISTS paused_by_admin BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. RPC para toggle — SECURITY DEFINER para contornar RLS de system triggers
CREATE OR REPLACE FUNCTION public.set_system_trigger_paused(
  p_trigger_id UUID,
  p_paused     BOOLEAN
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
BEGIN
  -- Apenas admin ou owner pode pausar
  SELECT role INTO v_role
    FROM public.profiles
    WHERE id = auth.uid();

  IF v_role NOT IN ('admin', 'owner') THEN
    RAISE EXCEPTION 'Apenas administradores podem pausar automações do sistema'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Atualiza apenas triggers de sistema da própria org
  UPDATE public.triggers
     SET paused_by_admin = p_paused,
         updated_at      = now()
   WHERE id       = p_trigger_id
     AND org_id   = public.my_org_id()
     AND is_system = TRUE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Automação não encontrada ou não é uma automação do sistema'
      USING ERRCODE = 'no_data_found';
  END IF;
END;
$$;

-- Permissão: apenas usuários autenticados (a RPC valida o papel internamente)
REVOKE ALL ON FUNCTION public.set_system_trigger_paused(UUID, BOOLEAN) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.set_system_trigger_paused(UUID, BOOLEAN) TO authenticated;
