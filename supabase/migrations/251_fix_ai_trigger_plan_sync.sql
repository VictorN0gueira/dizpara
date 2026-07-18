-- Migration 251: corrige sync_ai_triggers_on_plan_change para cobrir toda a
-- matriz de transição de plano, não só de/para 'inicial'.
--
-- Causa raiz: a versão anterior (migration 066) só tratava:
--   - downgrade PARA 'inicial' (desabilita)
--   - upgrade DE 'inicial' PARA pro/business (reabilita — só funciona se o
--     gatilho já existir, o que só acontece se a org tiver passado por
--     'inicial' em algum momento desde a migration 065/066)
--
-- Isso deixa passar: basico→pro, basico→business (upgrade direto, pulando
-- 'inicial') — nenhuma das duas condições dispara, e como o gatilho nunca
-- existiu (seed_default_triggers só insere ai_qualify_lead se o plano JÁ
-- era pro/business NA CRIAÇÃO da org), o UPDATE não encontra nada pra
-- reabilitar. Orgs promovidas para Pro/Business depois da criação (ex.:
-- via painel admin, ou upgrade de assinatura real) nunca ganham o gatilho.

CREATE OR REPLACE FUNCTION public.sync_ai_triggers_on_plan_change()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_has_trigger boolean;
BEGIN
  IF NEW.plan IN ('pro', 'business') THEN
    -- Garante que o gatilho existe e está habilitado — cobre QUALQUER
    -- transição de entrada em pro/business, não só vinda de 'inicial'.
    SELECT EXISTS (
      SELECT 1 FROM public.triggers
      WHERE org_id = NEW.id AND action_type = 'ai_qualify_lead'
    ) INTO v_has_trigger;

    IF v_has_trigger THEN
      UPDATE public.triggers
      SET enabled = true
      WHERE org_id = NEW.id AND action_type = 'ai_qualify_lead';
    ELSE
      INSERT INTO public.triggers
        (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
      VALUES (
        NEW.id,
        '🤖 Qualificação automática por IA (WhatsApp)',
        'message_received', '{}', 'ai_qualify_lead', '{}',
        '[{"action_type":"ai_qualify_lead","action_payload":{}}]'::jsonb,
        true
      );
    END IF;

    IF OLD.plan NOT IN ('pro', 'business') THEN
      INSERT INTO public.notifications (org_id, title, body, type, link)
      VALUES (
        NEW.id,
        '🤖 Qualificação por IA agora disponível!',
        'Seu plano foi atualizado. Acesse Automações para ativar a qualificação automática de leads via WhatsApp.',
        'success',
        '/automations'
      );
    END IF;

  ELSIF OLD.plan IN ('pro', 'business') THEN
    -- Downgrade pra basico OU inicial (antes só cobria 'inicial').
    -- Desabilita em vez de deletar — preserva histórico/configuração,
    -- mesmo padrão já usado pelo restante desta função.
    UPDATE public.triggers
    SET enabled = false
    WHERE org_id = NEW.id AND action_type = 'ai_qualify_lead';
  END IF;

  RETURN NEW;
END;
$$;

-- ── Backfill: orgs JÁ em pro/business que ficaram sem o gatilho ─────────────
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT id FROM public.organizations
    WHERE plan IN ('pro', 'business')
      AND id NOT IN (
        SELECT org_id FROM public.triggers WHERE action_type = 'ai_qualify_lead'
      )
  LOOP
    INSERT INTO public.triggers
      (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
    VALUES (
      r.id,
      '🤖 Qualificação automática por IA (WhatsApp)',
      'message_received', '{}', 'ai_qualify_lead', '{}',
      '[{"action_type":"ai_qualify_lead","action_payload":{}}]'::jsonb,
      true
    );
  END LOOP;
END;
$$;
