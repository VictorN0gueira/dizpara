-- Defesa em profundidade: um admin/owner da propria org nao deve conseguir
-- setar provider='meta_official' via UPDATE direto (PATCH no PostgREST) numa
-- instancia que nunca passou pelo handshake OAuth real do Embedded Signup,
-- nem sobrescrever meta_token_vault_id com um vault_id arbitrario (oraculo
-- de descriptografia cross-tenant via get_meta_token). Achado na revisao de
-- seguranca da Task 6 (Fase 2, API oficial do WhatsApp).
--
-- ACHADO AO VIVO no dry-run desta propria migration (2026-09-19), antes de
-- aplicar: a abordagem original (REVOKE UPDATE (coluna) ... FROM
-- authenticated) e um NO-OP SILENCIOSO neste projeto -- confirmado com
-- has_column_privilege ANTES e DEPOIS do REVOKE, dentro de uma transacao de
-- teste, mostrando `true` nos dois casos. Causa raiz: REVOKE de coluna NAO
-- consegue sobrepor um GRANT de nivel de TABELA ja existente para o mesmo
-- privilegio -- e `authenticated` tem GRANT UPDATE de TABELA INTEIRA em
-- whatsapp_instances (confirmado via information_schema.role_table_grants),
-- porque este projeto usa RLS pra seguranca de linha, nao GRANT por coluna.
-- Isso significa que a mesma tecnica ja usada pra proteger
-- meta_token_vault_id na migration 515 e, na pratica, TAMBEM um no-op --
-- confirmado ao vivo (has_column_privilege('authenticated',
-- 'whatsapp_instances', 'meta_token_vault_id', 'UPDATE') = true em producao,
-- HOJE, mesmo com a migration 515 ja aplicada ha dias). O IDOR que a Fase 0
-- achava ter fechado nunca foi fechado de verdade.
--
-- Fix real: trigger BEFORE UPDATE que rejeita explicitamente qualquer
-- tentativa de alterar as 2 colunas sensiveis, mesmo com GRANT UPDATE de
-- tabela inteira -- e a UNICA forma que funciona nesse cenario, mesmo padrao
-- ja usado em prevent_profile_sensitive_update() (profiles.role/org_id/
-- permissions, tambem numa tabela com GRANT UPDATE amplo pra authenticated).
--
-- Analisado com cuidado pra nao quebrar o fluxo legitimo de renovacao de
-- token (meta-token-refresh, migration 518): a funcao
-- trg_whatsapp_instance_meta_token_vault_sync (migration 515) reusa o MESMO
-- meta_token_vault_id via vault.update_secret() quando OLD.meta_token_vault_id
-- ja existe (so troca o CONTEUDO do secret, nunca o ponteiro) -- entao
-- NEW.meta_token_vault_id nunca fica "distinto" de OLD nesse caminho
-- legitimo, so no caso de alguem tentar sobrescrever o ponteiro diretamente
-- (sem passar por meta_access_token). O reconnect de meta-embedded-signup-callback
-- tambem reenvia o MESMO provider='meta_official' que a linha ja tinha, entao
-- tambem nunca fica "distinto". Nao inclui evolution_vault_id/smtp_vault_id
-- (mesma classe de achado, tabelas/triggers diferentes, ainda nao mapeados
-- com a mesma profundidade) -- fica para correcao futura dedicada.

CREATE OR REPLACE FUNCTION public.prevent_whatsapp_instance_sensitive_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.meta_token_vault_id IS DISTINCT FROM OLD.meta_token_vault_id THEN
    RAISE EXCEPTION 'Alteração direta de meta_token_vault_id não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.provider IS DISTINCT FROM OLD.provider THEN
    RAISE EXCEPTION 'Alteração direta de provider não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_whatsapp_instance_sensitive_update() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_prevent_whatsapp_instance_sensitive_update ON public.whatsapp_instances;
CREATE TRIGGER trg_prevent_whatsapp_instance_sensitive_update
  BEFORE UPDATE ON public.whatsapp_instances
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_whatsapp_instance_sensitive_update();
