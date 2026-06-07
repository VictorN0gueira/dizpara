-- Migration 151: Isolamento de triggers por papel
--
-- BUG: A política isolamento_org_triggers permitia que membros (vendedores)
-- vissem, criassem, editassem e deletassem automações de qualquer usuário da org.
-- A tela de Automações não era para ser acessível por membros.
--
-- FIX:
-- - Membros NÃO veem triggers (SELECT retorna vazio)
-- - Apenas owner/admin podem fazer SELECT, INSERT, UPDATE, DELETE

-- Remove política anterior (sem restrição de papel)
DROP POLICY IF EXISTS isolamento_org_triggers ON public.triggers;

-- Admin/owner: acesso total apenas dentro da própria org
CREATE POLICY triggers_admin_all
  ON public.triggers
  FOR ALL
  USING (
    org_id = public.my_org_id()
    AND public.my_org_role() = ANY (ARRAY['owner', 'admin'])
  )
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() = ANY (ARRAY['owner', 'admin'])
  );

-- Membros: nenhuma visibilidade (SELECT retorna vazio, INSERT/UPDATE/DELETE bloqueados)
-- Não criar política separada para SELECT = members não veem nada (default deny).
