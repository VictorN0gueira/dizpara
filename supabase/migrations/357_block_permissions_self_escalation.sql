-- Ultimate Code Review — Fase 2.1 (CRÍTICO): auto-escalada de permissões
-- granulares via profiles.permissions.
--
-- A migration 141 já bloqueou role/org_id com REVOKE de coluna + trigger de
-- defesa dupla, exatamente por causa da mesma policy permissiva descrita
-- ali (`profile_update_own`, migration 054, permite UPDATE na própria linha
-- sem restringir colunas). Mas a coluna `permissions` (jsonb, adicionada
-- DEPOIS por 246_member_permissions.sql) nunca ganhou o mesmo REVOKE nem
-- entrou no trigger — qualquer membro comum pode fazer:
--   PATCH /rest/v1/profiles?id=eq.<seu_uuid> {"permissions":{"can_delete_leads":true,...}}
-- e a policy RESTRICTIVE `leads_member_delete` (migration 247) passa a
-- liberar DELETE em toda a org pra esse usuário — e o mesmo vale pros
-- outros 10 PermissionKey concedidos na UI (MemberPermissionsPanel) no
-- próximo reload, sem qualquer sinal para o owner.
--
-- Fix: mesmo padrão de 141 — REVOKE UPDATE(permissions) de `authenticated` +
-- estender o trigger de defesa dupla já existente. A RPC
-- `update_member_permissions` (246) é SECURITY DEFINER (roda como o dono da
-- função, não como o caller autenticado) — não é afetada por nenhuma das
-- duas defesas, continua sendo o único caminho legítimo para um owner
-- alterar permissões de um membro.
--
-- Achado ao verificar em produção nesta sessão: `has_column_privilege
-- ('authenticated','profiles','role','UPDATE')` retorna TRUE mesmo com o
-- REVOKE da migration 141 aplicado há muito tempo — algo fora do histórico
-- de migrations (bootstrap padrão do Supabase / GRANT ALL em schema public)
-- reconcede a privilégios de tabela que sobrescrevem REVOKEs de coluna. Ou
-- seja: a defesa real e efetivamente testada é o TRIGGER, não o REVOKE — a
-- linha REVOKE abaixo é mantida por paridade com 141 e como camada extra
-- caso o ambiente não tenha esse regrant, mas NÃO deve ser tratada como
-- suficiente sozinha. Confirmado com teste real: UPDATE de `permissions`
-- impersonando um usuário `authenticated` via JWT claim foi bloqueado pelo
-- trigger com a mensagem de erro esperada; UPDATE legítimo de outra coluna
-- (`name`) no mesmo contexto passou normalmente.

REVOKE UPDATE (permissions) ON TABLE public.profiles FROM authenticated;

CREATE OR REPLACE FUNCTION public.prevent_profile_sensitive_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- service_role e postgres (SECURITY DEFINER functions) passam sem restrição
  IF current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  -- Bloqueia alterações de role via sessão authenticated
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Alteração de papel (role) não permitida diretamente. Use as funções administrativas.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Bloqueia alterações de org_id (mudança de organização)
  IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'Alteração de organização não permitida diretamente.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Bloqueia alterações de permissions granulares (Fase 2.1) — só a RPC
  -- update_member_permissions (SECURITY DEFINER, owner-only) pode mudar isso.
  IF NEW.permissions IS DISTINCT FROM OLD.permissions THEN
    RAISE EXCEPTION 'Alteração de permissões não permitida diretamente. Use as funções administrativas.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;
