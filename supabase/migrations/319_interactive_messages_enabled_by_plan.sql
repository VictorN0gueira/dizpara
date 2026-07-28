-- ═══════════════════════════════════════════════════════════════════════════════
-- Fase 5.3 da auditoria completa (2026-07-28): a feature de mensagens
-- interativas (botões/listas/CTA) já está construída e validada em produção
-- (gate de aquecimento, editores, validação — Fases 10-14 da feature), mas
-- interactive_messages_enabled continuava DEFAULT false sem nenhum caminho
-- de ativação (nem UI, nem RPC) — enquanto Landing/Billing vendiam "mensagens
-- com botões" como benefício incluso nos planos Starter/Pro/Business.
--
-- Decisão do usuário: ligar por padrão nos planos que a landing promete
-- (não remover a promessa). Mesmo padrão de leads_storage_cap_for_plan
-- (migration 293) — função pura lida do banco + trigger que sincroniza a
-- cada escrita de plano (INSERT ou UPDATE OF plan), cobrindo de uma vez os
-- múltiplos call-sites que gravam organizations.plan (change-plan,
-- admin-actions, stripe-webhook) sem precisar tocar em nenhum deles.
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.interactive_messages_enabled_for_plan(p_plan text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT p_plan IN ('inicial', 'pro', 'business');
$$;

CREATE OR REPLACE FUNCTION public._sync_interactive_messages_enabled()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.interactive_messages_enabled := public.interactive_messages_enabled_for_plan(NEW.plan);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_interactive_messages_enabled ON public.organizations;
CREATE TRIGGER trg_sync_interactive_messages_enabled
  BEFORE INSERT OR UPDATE OF plan ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public._sync_interactive_messages_enabled();

REVOKE ALL ON FUNCTION public.interactive_messages_enabled_for_plan(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.interactive_messages_enabled_for_plan(text) TO authenticated, service_role;

-- Backfill único: liga a feature pra todas as orgs já em plano pago (o
-- aquecimento de número, já existente, continua sendo a guarda de anti-ban —
-- isto só libera a UI/validação, não pula o gate de warmup por dia).
UPDATE public.organizations
SET interactive_messages_enabled = public.interactive_messages_enabled_for_plan(plan)
WHERE interactive_messages_enabled IS DISTINCT FROM public.interactive_messages_enabled_for_plan(plan);

NOTIFY pgrst, 'reload schema';
