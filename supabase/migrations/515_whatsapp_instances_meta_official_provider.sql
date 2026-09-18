-- Migration 515 — Fase 0 da integração com a API oficial do WhatsApp (Meta
-- Cloud API via Embedded Signup, modelo Tech Provider). Ver
-- docs/superpowers/specs/2026-09-17-whatsapp-api-oficial-design.md.
--
-- whatsapp_instances ganha um segundo provedor possível. `provider` default
-- 'evolution' garante que toda linha existente continua correta sem
-- backfill nenhum. evolution_url/evolution_key eram NOT NULL desde
-- 001_initial.sql (só existia Evolution) -- uma instância oficial não tem
-- nenhum dos dois, então o DROP NOT NULL é obrigatório: sem ele o INSERT de
-- uma instância oficial falha.
ALTER TABLE public.whatsapp_instances
  ADD COLUMN provider text NOT NULL DEFAULT 'evolution'
    CHECK (provider IN ('evolution', 'meta_official')),
  ADD COLUMN waba_id text,
  ADD COLUMN phone_number_id text,
  ADD COLUMN display_phone_number text,
  ADD COLUMN meta_access_token text,
  ADD COLUMN meta_token_vault_id uuid,
  ADD COLUMN meta_token_expires_at timestamptz,
  ADD COLUMN quality_rating text,
  ADD COLUMN messaging_limit_tier text,
  ALTER COLUMN evolution_url DROP NOT NULL,
  ALTER COLUMN evolution_key DROP NOT NULL;

COMMENT ON COLUMN public.whatsapp_instances.provider IS
  'evolution = WhatsApp Web automatizado (self-hosted); meta_official = API oficial da Meta via Embedded Signup (Tech Provider, cliente é dono da WABA)';
COMMENT ON COLUMN public.whatsapp_instances.meta_access_token IS
  'Efêmero -- trigger whatsapp_instance_meta_token_vault_sync move pro Vault e zera esta coluna, igual evolution_key (migration 085)';

-- Réplica exata do padrão de trg_whatsapp_instance_vault_sync (085) pro
-- token da Meta -- mesma mecânica: intercepta o valor em texto puro, cria
-- ou atualiza o secret no Vault, zera a coluna.
CREATE OR REPLACE FUNCTION public.trg_whatsapp_instance_meta_token_vault_sync()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.meta_access_token IS NOT NULL AND NEW.meta_access_token != '' THEN
    IF TG_OP = 'UPDATE' AND OLD.meta_token_vault_id IS NOT NULL THEN
      PERFORM vault.update_secret(OLD.meta_token_vault_id, NEW.meta_access_token, NULL, NULL, NULL);
      NEW.meta_token_vault_id := OLD.meta_token_vault_id;
    ELSE
      NEW.meta_token_vault_id := vault.create_secret(
        NEW.meta_access_token,
        'meta_token_' || NEW.id::text,
        'Meta WhatsApp access token -- instance ' || NEW.id::text
      );
    END IF;
    NEW.meta_access_token := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS whatsapp_instance_meta_token_vault_sync ON public.whatsapp_instances;
CREATE TRIGGER whatsapp_instance_meta_token_vault_sync
BEFORE INSERT OR UPDATE OF meta_access_token ON public.whatsapp_instances
FOR EACH ROW EXECUTE FUNCTION public.trg_whatsapp_instance_meta_token_vault_sync();

-- Retorna o token da Meta desencriptado -- só pra Edge Functions via
-- service_role (nunca chamado com JWT de usuário comum). Mesma forma de
-- get_evolution_key (085), MAS o REVOKE abaixo nomeia PUBLIC, anon e
-- authenticated explicitamente -- get_evolution_key/get_smtp_password
-- originais só faziam "REVOKE ALL ... FROM PUBLIC", e o CLAUDE.md deste
-- projeto documenta que isso já foi um no-op real (ALTER DEFAULT PRIVILEGES
-- concede EXECUTE direto pra anon/authenticated, não via o pseudo-role
-- PUBLIC). Esta função nova já nasce com a forma corrigida -- não repetir
-- o gap antigo.
CREATE OR REPLACE FUNCTION public.get_meta_token(p_instance_id UUID)
RETURNS TEXT
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT decrypted_secret::TEXT
  FROM vault.decrypted_secrets
  WHERE id = (
    SELECT meta_token_vault_id FROM public.whatsapp_instances WHERE id = p_instance_id
  );
$$;

REVOKE ALL ON FUNCTION public.get_meta_token(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_meta_token(UUID) TO service_role;

-- meta_token_vault_id é o ponteiro pro segredo real no Vault -- se um
-- admin/owner da própria org conseguisse escrever esse UUID diretamente
-- (sem passar pelo trigger, que só intercepta meta_access_token), poderia
-- apontar pra QUALQUER outro secret do sistema (token de outra org,
-- evolution_vault_id, smtp_vault_id) e a RPC get_meta_token viraria um
-- oráculo de descriptografia cross-tenant. REVOKE por coluna não quebra o
-- trigger: a checagem de privilégio de coluna é sobre o SET do comando SQL
-- original, não sobre atribuição interna de um trigger SECURITY DEFINER.
REVOKE UPDATE (meta_token_vault_id) ON public.whatsapp_instances FROM authenticated;

-- phone_number_id é global e único no mundo real (atribuído pela Meta) --
-- é o campo que o webhook (Fase 3) vai usar pra rotear mensagem recebida
-- até a instância certa. Índice parcial (só linhas preenchidas) evita
-- sequential scan e impede duas instâncias acabarem com o mesmo número.
CREATE UNIQUE INDEX idx_whatsapp_instances_phone_number_id
  ON public.whatsapp_instances (phone_number_id)
  WHERE phone_number_id IS NOT NULL;
