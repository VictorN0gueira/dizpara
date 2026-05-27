-- Migration 085: Encriptação de credenciais em repouso via Supabase Vault.
--
-- Problema: smtp_password e evolution_key estavam em texto puro na DB.
-- SELECT bloqueado para roles de cliente (migration 083), mas um dump de banco
-- ainda expõe os valores. Supabase Vault usa pgsodium (AES-256-GCM) para
-- armazenar segredos encriptados, acessíveis apenas via view vault.decrypted_secrets
-- que exige service_role.
--
-- Estratégia:
--   1. Adiciona colunas smtp_vault_id e evolution_vault_id para referenciar vault.secrets
--   2. Migra smtp_passwords existentes (5 registros) para o Vault e nulifica o texto puro
--   3. Cria funções SECURITY DEFINER (só service_role) para leitura das credenciais
--   4. Cria triggers que interceptam writes e encriptam automaticamente
--
-- Edge Functions: send-email e trigger-processor já foram atualizados para chamar
-- as funções get_smtp_password() e get_evolution_key() em vez de ler a coluna diretamente.

-- ── 1. Colunas de referência ao Vault ────────────────────────────────────────
ALTER TABLE public.email_configs
  ADD COLUMN IF NOT EXISTS smtp_vault_id UUID;

ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS evolution_vault_id UUID;

-- ── 2. Migrar smtp_passwords existentes para o Vault ─────────────────────────
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT id, smtp_password
    FROM public.email_configs
    WHERE smtp_password IS NOT NULL
      AND smtp_password != ''
      AND smtp_vault_id IS NULL
  LOOP
    UPDATE public.email_configs
    SET
      smtp_vault_id = vault.create_secret(
        r.smtp_password,
        'smtp_' || r.id::text,
        'SMTP password — config ' || r.id::text
      ),
      smtp_password = NULL
    WHERE id = r.id;
  END LOOP;
END;
$$;

-- ── 3. Funções de leitura segura (só service_role executa) ───────────────────

-- Retorna smtp_password desencriptado para a Edge Function send-email / trigger-processor
CREATE OR REPLACE FUNCTION public.get_smtp_password(p_config_id UUID)
RETURNS TEXT
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT decrypted_secret::TEXT
  FROM vault.decrypted_secrets
  WHERE id = (
    SELECT smtp_vault_id FROM public.email_configs WHERE id = p_config_id
  );
$$;

REVOKE ALL ON FUNCTION public.get_smtp_password(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_smtp_password(UUID) TO service_role;

-- Retorna evolution_key desencriptado para as Edge Functions de WhatsApp
CREATE OR REPLACE FUNCTION public.get_evolution_key(p_instance_id UUID)
RETURNS TEXT
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT decrypted_secret::TEXT
     FROM vault.decrypted_secrets
     WHERE id = wi.evolution_vault_id),
    wi.evolution_key  -- fallback: instâncias antigas sem vault_id ainda funcionam
  )
  FROM public.whatsapp_instances wi
  WHERE wi.id = p_instance_id;
$$;

REVOKE ALL ON FUNCTION public.get_evolution_key(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_evolution_key(UUID) TO service_role;

-- ── 4. Triggers: encripta automaticamente novos writes ───────────────────────

-- email_configs: intercepta smtp_password no INSERT e UPDATE
CREATE OR REPLACE FUNCTION public.trg_email_config_vault_sync()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.smtp_password IS NOT NULL AND NEW.smtp_password != '' THEN
    IF TG_OP = 'UPDATE' AND OLD.smtp_vault_id IS NOT NULL THEN
      -- Atualiza secret existente no Vault
      PERFORM vault.update_secret(OLD.smtp_vault_id, NEW.smtp_password, NULL, NULL, NULL);
      NEW.smtp_vault_id := OLD.smtp_vault_id;
    ELSE
      -- Cria novo secret no Vault
      NEW.smtp_vault_id := vault.create_secret(
        NEW.smtp_password,
        'smtp_' || NEW.id::text,
        'SMTP password — config ' || NEW.id::text
      );
    END IF;
    NEW.smtp_password := NULL;  -- Remove texto puro após encriptar
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS email_config_vault_sync ON public.email_configs;
CREATE TRIGGER email_config_vault_sync
BEFORE INSERT OR UPDATE OF smtp_password ON public.email_configs
FOR EACH ROW EXECUTE FUNCTION public.trg_email_config_vault_sync();

-- whatsapp_instances: intercepta evolution_key no INSERT e UPDATE
CREATE OR REPLACE FUNCTION public.trg_whatsapp_instance_vault_sync()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.evolution_key IS NOT NULL AND NEW.evolution_key != '' THEN
    IF TG_OP = 'UPDATE' AND OLD.evolution_vault_id IS NOT NULL THEN
      PERFORM vault.update_secret(OLD.evolution_vault_id, NEW.evolution_key, NULL, NULL, NULL);
      NEW.evolution_vault_id := OLD.evolution_vault_id;
    ELSE
      NEW.evolution_vault_id := vault.create_secret(
        NEW.evolution_key,
        'evolution_' || NEW.id::text,
        'Evolution API key — instance ' || NEW.id::text
      );
    END IF;
    NEW.evolution_key := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS whatsapp_instance_vault_sync ON public.whatsapp_instances;
CREATE TRIGGER whatsapp_instance_vault_sync
BEFORE INSERT OR UPDATE OF evolution_key ON public.whatsapp_instances
FOR EACH ROW EXECUTE FUNCTION public.trg_whatsapp_instance_vault_sync();
