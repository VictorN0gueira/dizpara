-- Migration 568: Webhooks de saída da API pública — schema (endpoints + fila de
-- entregas), limite por plano e limpeza do segredo no Vault.
--
-- DECISÕES (cada uma resolve uma armadilha real do CLAUDE.md):
--
-- 1) Ambas as tabelas ficam FECHADAS pra `authenticated` (RLS ligada, zero
--    policy, zero GRANT). Toda leitura/escrita passa por RPCs SECURITY DEFINER
--    (migration 569). Motivo: `REVOKE UPDATE (coluna)` é no-op aqui quando a
--    role tem GRANT de tabela inteira -- e `secret_vault_id`/`status`/
--    `consecutive_failures` nunca podem ser escritos direto pelo cliente.
--
-- 2) O segredo HMAC é RECUPERÁVEL (Vault, `secret_vault_id`) -- ao contrário do
--    token de API (só hash) --, porque o worker precisa do segredo em claro
--    pra ASSINAR cada entrega. Ele só é mostrado ao usuário na criação e na
--    rotação.
--
-- 3) Apagar o endpoint apaga o segredo do Vault (trigger BEFORE DELETE).
--    O trigger também dispara no ON DELETE CASCADE vindo de `organizations`,
--    então excluir a org/conta não deixa segredo órfão no Vault (mesma classe
--    de gap fechada na Fase 6 da mega-auditoria pra email/evolution/ia).
--
-- 4) Limite de endpoints por plano com trigger `FOR UPDATE` na linha da org
--    (NUNCA `FOR SHARE` -- ver CLAUDE.md, migration 493): 2 inserts
--    simultâneos não podem ambos passar do limite.
--
-- 5) Sem CHECK contra o universo de eventos válidos (mesma razão dos escopos
--    na 565: um universo que encolha no futuro quebraria UPDATEs de linhas
--    antigas). A validação do universo é feita na RPC de criação, via
--    `api_webhook_event_types()`.
--
-- 6) A URL só aceita https:// e não aceita credenciais embutidas
--    (user:pass@host). A proteção REAL contra SSRF é feita no dispatcher, a
--    cada entrega, resolvendo o DNS (`isPublicHttpUrlResolved`) -- o CHECK
--    aqui é só higiene de formato.

CREATE TABLE IF NOT EXISTS public.api_webhook_endpoints (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- SET NULL: o endpoint pertence à org, não ao usuário que o criou -- se o
  -- perfil sair, a integração do cliente não pode parar de funcionar.
  created_by           uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  name                 text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  url                  text NOT NULL
                         CHECK (char_length(url) <= 2048)
                         CHECK (url ~* '^https://[^@/?#[:space:]]+([/?#][^[:space:]]*)?$'),
  secret_vault_id      uuid NOT NULL,
  events               text[] NOT NULL CHECK (cardinality(events) >= 1),
  status               text NOT NULL DEFAULT 'active'
                         CHECK (status IN ('active', 'paused', 'disabled')),
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_success_at      timestamptz,
  last_failure_at      timestamptz,
  disabled_at          timestamptz,
  disabled_reason      text CHECK (disabled_reason IS NULL OR char_length(disabled_reason) <= 500),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- Listagem da org e contagem pro trigger de limite; também cobre o FK.
CREATE INDEX IF NOT EXISTS idx_api_webhook_endpoints_org
  ON public.api_webhook_endpoints (org_id);
-- Fan-out do enqueue: só endpoints ativos da org.
CREATE INDEX IF NOT EXISTS idx_api_webhook_endpoints_org_active
  ON public.api_webhook_endpoints (org_id) WHERE status = 'active';

DROP TRIGGER IF EXISTS api_webhook_endpoints_updated_at ON public.api_webhook_endpoints;
CREATE TRIGGER api_webhook_endpoints_updated_at
  BEFORE UPDATE ON public.api_webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

ALTER TABLE public.api_webhook_endpoints ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.api_webhook_endpoints FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.api_webhook_endpoints TO service_role;

COMMENT ON TABLE public.api_webhook_endpoints IS
  'Endpoints de webhook de saída da API pública. Acesso SOMENTE via RPCs SECURITY DEFINER (migration 569) -- sem GRANT pra authenticated de propósito. secret_vault_id aponta pro segredo HMAC no Vault (recuperável, o worker precisa dele pra assinar).';

CREATE TABLE IF NOT EXISTS public.api_webhook_deliveries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  endpoint_id      uuid NOT NULL REFERENCES public.api_webhook_endpoints(id) ON DELETE CASCADE,
  event_type       text NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 64),
  -- Envelope completo já pronto ({id, api_version, event, created_at,
  -- organization_id, data}). Teto de 256 KB: um bug que tente enfileirar um
  -- payload gigante falha no INSERT em vez de inchar a fila.
  payload          jsonb NOT NULL CHECK (octet_length(payload::text) <= 262144),
  status           text NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'delivering', 'delivered', 'exhausted')),
  attempts         integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts     integer NOT NULL DEFAULT 6 CHECK (max_attempts BETWEEN 1 AND 20),
  next_retry_at    timestamptz NOT NULL DEFAULT now(),
  claimed_at       timestamptz,
  last_attempt_at  timestamptz,
  response_code    integer,
  response_snippet text CHECK (response_snippet IS NULL OR char_length(response_snippet) <= 1000),
  last_error       text CHECK (last_error IS NULL OR char_length(last_error) <= 1000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  delivered_at     timestamptz
);

-- Fila do worker: só pendentes, ordenadas pelo próximo retry.
CREATE INDEX IF NOT EXISTS idx_api_webhook_deliveries_queue
  ON public.api_webhook_deliveries (next_retry_at) WHERE status = 'pending';
-- Reclaim de entregas "presas" em 'delivering' (worker que morreu no meio).
CREATE INDEX IF NOT EXISTS idx_api_webhook_deliveries_delivering
  ON public.api_webhook_deliveries (claimed_at) WHERE status = 'delivering';
-- Log por endpoint na UI (também cobre o FK de endpoint_id).
CREATE INDEX IF NOT EXISTS idx_api_webhook_deliveries_endpoint
  ON public.api_webhook_deliveries (endpoint_id, created_at DESC);
-- Teto de backlog por endpoint no enqueue (conta só pendentes/em andamento):
-- parcial, então o custo independe de quantas entregas JÁ concluídas o
-- endpoint acumulou nos 7-30 dias de retenção.
CREATE INDEX IF NOT EXISTS idx_api_webhook_deliveries_open
  ON public.api_webhook_deliveries (endpoint_id) WHERE status IN ('pending', 'delivering');
-- FK de org_id (ON DELETE CASCADE da org varre por aqui, sem seq scan).
CREATE INDEX IF NOT EXISTS idx_api_webhook_deliveries_org
  ON public.api_webhook_deliveries (org_id);
-- Expurgo por idade (cleanup_old_data, migration 570).
CREATE INDEX IF NOT EXISTS idx_api_webhook_deliveries_created
  ON public.api_webhook_deliveries (created_at);

ALTER TABLE public.api_webhook_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.api_webhook_deliveries FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.api_webhook_deliveries TO service_role;

COMMENT ON TABLE public.api_webhook_deliveries IS
  'Fila + log de entregas de webhook de saída. Acesso SOMENTE via RPCs (migration 569). Expurgada por cleanup_old_data (migration 570): entregues após 7 dias, o resto após 30.';

-- ─────────────────────────────────────────────────────────────────────────────
-- Universo de eventos. Fonte única no banco -- o teste de paridade do frontend
-- (src/features/api/lib/__tests__) lê ESTE array literal e compara com
-- apiWebhookEvents.ts.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_webhook_event_types()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT ARRAY[
    'lead.created', 'lead.updated', 'lead.status_changed',
    'message.received',
    'campaign.completed',
    'form.submitted'
  ]::text[];
$$;

REVOKE ALL ON FUNCTION public.api_webhook_event_types() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_webhook_event_types() TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- Limite de endpoints por plano (Básico 1 / Starter 3 / Pro 10 / Business 25,
-- definido em plan_resource_limit na 566; override por org em
-- organizations.api_webhook_endpoints_limit). Conta TODOS os endpoints
-- (ativo, pausado ou desativado): ocupam slot até serem apagados.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.enforce_api_webhook_endpoints_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan     text;
  v_override integer;
  v_limit    integer;
  v_count    integer;
BEGIN
  -- FOR UPDATE (nunca FOR SHARE): serializa INSERTs concorrentes da mesma org.
  SELECT plan, api_webhook_endpoints_limit INTO v_plan, v_override
    FROM public.organizations WHERE id = NEW.org_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NEW; -- a FK de org_id falha logo em seguida com erro claro
  END IF;

  v_limit := COALESCE(v_override, public.plan_resource_limit(v_plan, 'api_webhook_endpoints'));

  SELECT count(*) INTO v_count
    FROM public.api_webhook_endpoints WHERE org_id = NEW.org_id;

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % endpoint(s) de webhook atingido para o plano %. Remova um endpoint ou faça upgrade.', v_limit, v_plan
      USING ERRCODE = 'check_violation', HINT = 'plan_limit_exceeded:api_webhook_endpoints';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_api_webhook_endpoints_limit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_api_webhook_endpoints_limit() TO service_role;

DROP TRIGGER IF EXISTS trg_enforce_api_webhook_endpoints_limit ON public.api_webhook_endpoints;
CREATE TRIGGER trg_enforce_api_webhook_endpoints_limit
  BEFORE INSERT ON public.api_webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_api_webhook_endpoints_limit();

-- ─────────────────────────────────────────────────────────────────────────────
-- Apagar o endpoint apaga o segredo do Vault (também no CASCADE da org).
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cleanup_api_webhook_endpoint_secret()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM vault.secrets WHERE id = OLD.secret_vault_id;
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_api_webhook_endpoint_secret() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_api_webhook_endpoint_secret() TO service_role;

DROP TRIGGER IF EXISTS trg_cleanup_api_webhook_endpoint_secret ON public.api_webhook_endpoints;
CREATE TRIGGER trg_cleanup_api_webhook_endpoint_secret
  BEFORE DELETE ON public.api_webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION public.cleanup_api_webhook_endpoint_secret();

NOTIFY pgrst, 'reload schema';
