-- Migration 084: Hardening de segurança — 5 gaps identificados na auditoria pós-lançamento.
--
-- FIX 1: email_tracking_links — DROP policy "service_all" (qual = true, roles = public)
--         Qualquer usuário autenticado conseguia fazer ALL operations em registros de QUALQUER org.
--         service_role não precisa de policy explícita — já bypassa RLS por design.
--
-- FIX 2: ai_daily_quota — habilitar RLS.
--         Sem RLS, usuário autenticado podia ler quotas de outras orgs ou inserir entradas falsas
--         para travar a feature de IA de um concorrente (ou zerar a própria quota).
--
-- FIX 3: webhook_rate_counters — habilitar RLS.
--         Sem RLS, qualquer usuário autenticado podia deletar contadores e anular o rate limiting.
--
-- FIX 4: 5 funções SECURITY DEFINER sem search_path fixo.
--         Sem SET search_path, um atacante que criasse objeto com mesmo nome em schema acessível
--         poderia interferir na execução dessas funções privilegiadas (search_path injection).
--
-- FIX 5: Revogar INSERT/UPDATE/REFERENCES de "anon" em colunas sensíveis.
--         role anon nunca deve escrever em email_configs ou whatsapp_instances.
--         RLS já bloqueia na prática, mas defense-in-depth exige remover o grant.

-- ── FIX 1: email_tracking_links — remover policy permissiva ──────────────────
DROP POLICY IF EXISTS "service_all" ON public.email_tracking_links;

-- Garante que operações de escrita (insert/update/delete) ainda funcionem para service_role
-- via Edge Functions — service_role bypassa RLS, nenhuma policy adicional necessária.
-- Usuários autenticados ficam com apenas SELECT (via policy select_own_org existente).

-- ── FIX 2: ai_daily_quota — habilitar RLS ────────────────────────────────────
ALTER TABLE public.ai_daily_quota ENABLE ROW LEVEL SECURITY;

-- Nenhuma policy explícita necessária: service_role (usado pelas Edge Functions) bypassa RLS.
-- Usuários autenticados e anon ficam sem acesso, o que é o comportamento correto
-- (esta tabela é controle interno de quota, nunca exposta ao cliente).

-- ── FIX 3: webhook_rate_counters — habilitar RLS ─────────────────────────────
ALTER TABLE public.webhook_rate_counters ENABLE ROW LEVEL SECURITY;

-- Mesmo racional do fix 2: controle interno acessado apenas por Edge Functions via service_role.

-- ── FIX 4: search_path nas funções SECURITY DEFINER ─────────────────────────
ALTER FUNCTION public.campaigns_update_counts()
  SET search_path = public;

ALTER FUNCTION public.increment_campaign_click(p_campaign_id uuid)
  SET search_path = public;

ALTER FUNCTION public.increment_campaign_open(p_campaign_id uuid)
  SET search_path = public;

ALTER FUNCTION public.sync_ai_triggers_on_plan_change()
  SET search_path = public;

ALTER FUNCTION public.trg_recalc_lead_score()
  SET search_path = public;

-- ── FIX 5: Revogar grants de escrita de anon em colunas sensíveis ─────────────
-- anon nunca deve ter permissão de escrever credenciais, mesmo que RLS bloqueie na prática.
REVOKE INSERT, UPDATE, REFERENCES ON public.email_configs FROM anon;
REVOKE INSERT, UPDATE, REFERENCES ON public.whatsapp_instances FROM anon;

-- Revoga TODOS os grants de escrita de anon — DELETE, TRIGGER, TRUNCATE também.
-- anon nunca deve ter qualquer operação de escrita em tabelas de configuração sensível.
-- authenticated mantém acesso completo de escrita pois precisa salvar configs via frontend.
REVOKE DELETE, TRIGGER, TRUNCATE ON public.email_configs FROM anon;
REVOKE DELETE, TRIGGER, TRUNCATE ON public.whatsapp_instances FROM anon;
