-- Fecha um achado de seguranca real, registrado como PENDENTE desde a Fase 0
-- da integracao com a API oficial do WhatsApp (2026-09-18) e nunca corrigido:
-- evolution_vault_id (whatsapp_instances) e smtp_vault_id (email_configs)
-- podem ser sobrescritos por QUALQUER admin/owner da propria org via UPDATE
-- direto (PATCH via PostgREST), porque authenticated tem GRANT UPDATE de
-- TABELA INTEIRA nas duas tabelas (RLS e o modelo de seguranca aqui, nao
-- GRANT por coluna). Um UUID arbitrario nessa coluna, se coincidir com o
-- vault.secrets.id de QUALQUER outro segredo do sistema (de outra org, ou
-- ate um segredo de infraestrutura), transforma get_evolution_key()/
-- get_smtp_password() num oraculo de descriptografia cross-tenant.
--
-- Confirmado ao vivo em producao ANTES desta migration:
--   has_column_privilege('authenticated','whatsapp_instances','evolution_vault_id','UPDATE') = true
--   has_column_privilege('authenticated','email_configs','smtp_vault_id','UPDATE') = true
--
-- Mesma armadilha ja documentada no CLAUDE.md: REVOKE UPDATE (coluna) e um
-- NO-OP silencioso quando a tabela ja tem GRANT UPDATE de tabela inteira --
-- confirmado ao vivo pra este EXATO cenario na migration 519 (que fechou o
-- mesmo buraco pra meta_token_vault_id/provider). Fix real: trigger
-- BEFORE UPDATE que rejeita explicitamente qualquer tentativa de alterar a
-- coluna sensivel, mesmo com GRANT UPDATE amplo.
--
-- whatsapp_instances: estende a funcao ja existente
-- prevent_whatsapp_instance_sensitive_update() (migration 519) em vez de
-- criar um trigger novo -- preserva os 2 checks ja existentes (meta_token_vault_id,
-- provider) e adiciona o 3o (evolution_vault_id). O trigger
-- trg_prevent_whatsapp_instance_sensitive_update ja dispara ANTES de
-- whatsapp_instance_vault_sync em ordem alfabetica ("trg_..." < "whatsapp_...").
-- Isso importa: o fluxo legitimo de reconexao (UPDATE ... SET evolution_key = '...')
-- chega neste check ANTES do trigger de sync rodar, entao NEW.evolution_vault_id
-- ainda e igual a OLD.evolution_vault_id nesse ponto (o sync ainda nao rodou) --
-- so uma tentativa de setar evolution_vault_id DIRETO no mesmo UPDATE seria
-- pega aqui. Mesma logica ja provada funcionando pra meta_token_vault_id.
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
  IF NEW.evolution_vault_id IS DISTINCT FROM OLD.evolution_vault_id THEN
    RAISE EXCEPTION 'Alteração direta de evolution_vault_id não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

-- email_configs: NENHUM trigger protetor existia antes desta migration.
-- Nome escolhido de propósito ("email_config_prevent_sensitive_update",
-- não "trg_prevent_...") pra ordenar ALFABETICAMENTE ANTES de
-- "email_config_vault_sync" (migration 085) -- "p" < "v" -- garantindo que
-- este check rode antes do trigger de sync trocar smtp_vault_id no fluxo
-- legítimo de trocar a senha SMTP. Um nome começando com "trg_" ordenaria
-- DEPOIS (t > e) e quebraria toda troca legítima de senha SMTP.
CREATE OR REPLACE FUNCTION public.prevent_email_config_sensitive_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.smtp_vault_id IS DISTINCT FROM OLD.smtp_vault_id THEN
    RAISE EXCEPTION 'Alteração direta de smtp_vault_id não permitida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_email_config_sensitive_update() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS email_config_prevent_sensitive_update ON public.email_configs;
CREATE TRIGGER email_config_prevent_sensitive_update
  BEFORE UPDATE ON public.email_configs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_email_config_sensitive_update();
