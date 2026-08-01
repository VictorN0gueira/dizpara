-- ─────────────────────────────────────────────────────────────────────────────
-- 385: sync_ai_triggers_on_plan_change não força mais reativação em Pro<->Business
--
-- PROBLEMA (Ultimate Code Review, achado 7.14 — MÉDIO):
--   O trigger trg_sync_ai_triggers_on_plan_change (migration 158) já dispara
--   só quando OLD.plan IS DISTINCT FROM NEW.plan — não é um bug de
--   reconfirmação do mesmo plano. O bug real: dentro da função, quando
--   NEW.plan está em ('pro','business') E o trigger ai_qualify_lead JÁ
--   EXISTE (v_has_trigger=true), a função faz UPDATE ... SET enabled=true
--   incondicionalmente — mesmo numa transição Pro→Business ou Business→Pro,
--   onde o usuário já tinha acesso à IA antes e pode ter desligado a
--   qualificação deliberadamente pelo painel de Automações. Um upgrade
--   Pro→Business reativa a força a qualificação sem avisar (a notificação
--   de "IA disponível" só dispara quando OLD.plan NOT IN ('pro','business'),
--   então esse caso nem gera aviso — é uma reativação 100% silenciosa).
--
--   O achado também citava um `NOT IN (subquery)` no backfill que quebraria
--   com org_id NULL — confirmado que triggers.org_id é NOT NULL, então essa
--   parte nunca foi acionável na prática (nenhuma ação necessária; 0 orgs
--   pro/business estão sem o trigger hoje).
--
-- FIX: só força enabled=true quando é uma transição de ENTRADA em pro/business
--   vinda de um plano SEM IA (OLD.plan NOT IN ('pro','business')) — mesmo
--   guard já usado corretamente pelo bloco de notificação, agora aplicado
--   também à reativação. Trânsito entre pro e business preserva o
--   enabled/disabled que o usuário já tinha escolhido.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.sync_ai_triggers_on_plan_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_has_trigger boolean;
BEGIN
  IF NEW.plan IN ('pro', 'business') THEN
    SELECT EXISTS (
      SELECT 1 FROM public.triggers
      WHERE org_id = NEW.id AND action_type = 'ai_qualify_lead'
    ) INTO v_has_trigger;

    IF v_has_trigger THEN
      -- Fix 7.14: só reativa a força numa entrada vinda de fora de pro/business.
      -- Pro<->Business preserva a escolha do usuário.
      IF OLD.plan NOT IN ('pro', 'business') THEN
        UPDATE public.triggers
        SET enabled = true
        WHERE org_id = NEW.id AND action_type = 'ai_qualify_lead';
      END IF;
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
    UPDATE public.triggers
    SET enabled = false
    WHERE org_id = NEW.id AND action_type = 'ai_qualify_lead';
  END IF;

  RETURN NEW;
END;
$$;
