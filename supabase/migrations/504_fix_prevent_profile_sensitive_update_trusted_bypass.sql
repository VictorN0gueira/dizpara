-- Migration 504 — corrige regressão real na migration 357: ao reescrever
-- prevent_profile_sensitive_update() via CREATE OR REPLACE (pra bloquear
-- também a coluna `permissions`), colou a versão ORIGINAL da migration 141
-- em vez da versão viva -- perdendo sem querer DOIS blocos de lógica que
-- migrations anteriores já tinham adicionado:
--   1. O bypass via GUC (`app.trusted_role_update`, migration 142) que RPCs
--      SECURITY DEFINER chamadas por uma sessão `authenticated` normal (não
--      service_role) precisam pra passar pelo trigger -- SECURITY DEFINER
--      muda `current_user` pra fins de permissão de objeto, mas NÃO muda o
--      GUC `role` (current_setting('role') continua 'authenticated').
--   2. TODO o bloco de proteção do aceite de termos (`app.trusted_terms_update`
--      + bloqueio de `accepted_terms_at`/`terms_version`, migrations 339/340)
--      -- achado adicional durante a verificação desta migration, não fazia
--      parte do relato original do bug. Confirmado por leitura direta: a 340
--      já tinha corrigido EXATAMENTE esse mesmo padrão de regressão uma vez
--      (a própria 339 tinha cometido o mesmo erro ao reescrever a função sem
--      colar o bypass da 142), mas a 357, mais recente, reintroduziu os dois
--      problemas de uma vez ao colar a versão errada de novo.
--
-- Mesmo padrão de "lógica perdida em CREATE OR REPLACE FUNCTION" já
-- documentado no CLAUDE.md deste projeto (plan_resource_limit(),
-- get_ready_sequence_steps()) -- confirmado por leitura direta das
-- migrations 141, 142, 245, 339, 340, 357 e 485, não suposição.
--
-- Efeito real em produção (confirmado por leitura de código, verificação ao
-- vivo pendente nesta mesma tarefa):
--   a) update_member_role() (versão viva, migration 245) já sinaliza o GUC
--      `app.trusted_role_update` corretamente antes do UPDATE, mas o trigger
--      não olha mais pra ele -- um dono de org normal promovendo/rebaixando
--      um membro pela tela normal do app recebe erro.
--   b) update_member_permissions() (versão viva, migration 485) NUNCA
--      sinalizou o GUC -- precisa ganhar isso agora, já que a 357 foi quem
--      introduziu o bloqueio de `permissions` no trigger sem atualizar essa
--      função em conjunto. Um dono de org tentando editar permissões
--      granulares de um membro recebe erro.
--   c) record_terms_acceptance() (versão viva hoje é a migration 348, que
--      supersede a 340 adicionando suporte a p_instance_id/Modo Livre do
--      WhatsApp, mas manteve o mesmo sinal de GUC) já sinaliza o GUC
--      `app.trusted_terms_update` corretamente antes do seu UPDATE, mas
--      como o trigger não bloqueia mais `accepted_terms_at`/`terms_version`
--      NEM olha pra esse GUC, o aceite de termos voltou a ser REPUDIÁVEL --
--      qualquer usuário autenticado pode, em tese, forjar
--      `PATCH /profiles?id=eq.<seu_uuid> {"accepted_terms_at":"<data
--      qualquer>","terms_version":"<versão qualquer>"}` via REST direto. O
--      REVOKE UPDATE de coluna da migration 339 NÃO é proteção suficiente
--      sozinho -- a própria migration 357 documentou, testando ao vivo, que
--      `has_column_privilege` retorna TRUE pra `authenticated` mesmo com
--      REVOKE de coluna aplicado (algo fora do histórico de migrations
--      reconcede privilégio de tabela que sobrescreve REVOKEs de coluna) --
--      ou seja, o TRIGGER é a defesa real, e estava desativada pra essas
--      colunas desde a 357. Risco de LGPD (prova de aceite de termos
--      deixa de ter valor probatório).
-- remove_org_member() não é afetada (deleta via auth.users, cascata -- não
-- passa por UPDATE em profiles.role/org_id/permissions).

-- ─── 1. Restaura o trigger com TODOS os blocos vivos combinados: bypass de
-- role de sistema (141) → bypass de GUC de role (142) → bypass de GUC de
-- termos (340) → bloqueio de role (141) → bloqueio de org_id (141) →
-- bloqueio de permissions (357) → bloqueio de accepted_terms_at (339) →
-- bloqueio de terms_version (339) ────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.prevent_profile_sensitive_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- service_role e postgres (SECURITY DEFINER functions conectando direto
  -- via service_role, ex. admin-actions/ctx.adminClient) passam sem restrição
  IF current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  -- Permite RPCs SECURITY DEFINER chamadas por uma sessão `authenticated`
  -- normal que sinalizaram contexto confiável via GUC local (migration 142)
  -- -- SECURITY DEFINER muda current_user pra fins de permissão de objeto,
  -- mas NÃO muda o GUC `role` (current_setting('role') continua
  -- 'authenticated' mesmo dentro da função). update_member_role() e
  -- update_member_permissions() (depois desta migration) sinalizam isso
  -- explicitamente antes do UPDATE sensível.
  IF current_setting('app.trusted_role_update', true) = 'true' THEN
    RETURN NEW;
  END IF;

  -- Permite record_terms_acceptance() (migration 340), que sinaliza contexto
  -- confiável via GUC local antes de atualizar accepted_terms_at/terms_version
  -- -- mesmo raciocínio do bypass acima, restaurado aqui depois de ter sido
  -- perdido pela mesma reescrita da migration 357.
  IF current_setting('app.trusted_terms_update', true) = 'true' THEN
    RETURN NEW;
  END IF;

  -- Bloqueia alterações de role via sessão authenticated não sinalizada
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Alteração de papel (role) não permitida diretamente. Use as funções administrativas.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Bloqueia alterações de org_id (mudança de organização)
  IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'Alteração de organização não permitida diretamente.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Bloqueia alterações de permissions granulares (migration 357, Fase 2.1)
  -- -- só a RPC update_member_permissions (SECURITY DEFINER, owner-only)
  -- pode mudar isso, e agora sinaliza o GUC corretamente (ver abaixo).
  IF NEW.permissions IS DISTINCT FROM OLD.permissions THEN
    RAISE EXCEPTION 'Alteração de permissões não permitida diretamente. Use as funções administrativas.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Bloqueia alterações de aceite de termos (migrations 339/340) -- só a RPC
  -- record_terms_acceptance (SECURITY DEFINER) pode mudar isso; sem este
  -- bloco o aceite de termos fica repudiável (risco de LGPD).
  IF NEW.accepted_terms_at IS DISTINCT FROM OLD.accepted_terms_at THEN
    RAISE EXCEPTION 'Alteração de aceite de termos não permitida diretamente. Use record_terms_acceptance().'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW.terms_version IS DISTINCT FROM OLD.terms_version THEN
    RAISE EXCEPTION 'Alteração de versão de termos não permitida diretamente. Use record_terms_acceptance().'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;

-- ─── 2. update_member_permissions() nunca sinalizou o GUC -- cola a versão
-- viva da migration 485 por inteiro (a mais recente, já corrigiu uma
-- vulnerabilidade de chamador anônimo) + acrescenta o set_config antes do
-- UPDATE, mesmo padrão já usado por update_member_role (migration 245) ──
CREATE OR REPLACE FUNCTION public.update_member_permissions(p_member_id uuid, p_permissions jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_caller_role text;
  v_caller_org  uuid;
  v_member_org  uuid;
  v_member_role text;
BEGIN
  SELECT role, org_id INTO v_caller_role, v_caller_org
  FROM public.profiles WHERE id = auth.uid();

  IF v_caller_role IS NULL OR v_caller_role <> 'owner' THEN
    RAISE EXCEPTION 'Apenas o dono da organização pode alterar permissões'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT org_id, role INTO v_member_org, v_member_role
  FROM public.profiles WHERE id = p_member_id;

  IF v_member_org IS NULL OR v_caller_org IS NULL OR v_member_org <> v_caller_org THEN
    RAISE EXCEPTION 'Membro não encontrado nesta organização'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_member_role = 'owner' THEN
    RAISE EXCEPTION 'Não é possível alterar permissões do dono da organização'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Sinaliza contexto confiável ao trigger (defense-in-depth, mesmo padrão
  -- de update_member_role migration 142/245) -- sem isso, o UPDATE abaixo
  -- é bloqueado pelo próprio trigger que esta função deveria conseguir
  -- passar (achado real, 2026-09-16: nunca tinha sido adicionado aqui,
  -- porque quando esta função foi criada -- migration 246 -- o trigger
  -- ainda não bloqueava `permissions`; só passou a bloquear na 357, sem
  -- atualizar esta função em conjunto).
  PERFORM set_config('app.trusted_role_update', 'true', true);

  UPDATE public.profiles
  SET permissions = p_permissions, updated_at = now()
  WHERE id = p_member_id;

  PERFORM set_config('app.trusted_role_update', 'false', true);
END;
$$;
REVOKE ALL ON FUNCTION public.update_member_permissions(uuid, jsonb) FROM PUBLIC, anon;
