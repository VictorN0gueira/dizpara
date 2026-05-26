-- Migration 066: Gate de plano para qualificação por IA
--
-- 1. Desabilita ai_qualify_lead para orgs no plano 'inicial' (existentes)
-- 2. Cria função + trigger Postgres para reagir a mudanças de plano (downgrade/upgrade)
-- 3. Adiciona RLS RESTRICTIVE policies no INSERT e UPDATE da tabela triggers
-- 4. Corrige seed_default_triggers: só cria ai_qualify_lead em Pro/Business

-- ── 1. Desabilita gatilhos existentes de orgs Starter ────────────────────────
UPDATE public.triggers
SET enabled = false
WHERE action_type = 'ai_qualify_lead'
  AND org_id IN (
    SELECT id FROM public.organizations WHERE plan = 'inicial'
  );

-- ── 2. Função que reage a mudança de plano ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.sync_ai_triggers_on_plan_change()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  -- Downgrade para Starter: desabilita ai_qualify_lead imediatamente
  IF NEW.plan = 'inicial' AND OLD.plan IS DISTINCT FROM 'inicial' THEN
    UPDATE public.triggers
    SET enabled = false
    WHERE org_id = NEW.id
      AND action_type = 'ai_qualify_lead';

  -- Upgrade para Pro/Business: reabilita gatilhos desabilitados pelo downgrade
  ELSIF NEW.plan IN ('pro', 'business') AND OLD.plan = 'inicial' THEN
    UPDATE public.triggers
    SET enabled = true
    WHERE org_id = NEW.id
      AND action_type = 'ai_qualify_lead';

    -- Notifica in-app sobre a feature disponível
    INSERT INTO public.notifications (org_id, title, body, type, link)
    VALUES (
      NEW.id,
      '🤖 Qualificação por IA agora disponível!',
      'Seu plano foi atualizado. Acesse Automações para ativar a qualificação automática de leads via WhatsApp.',
      'success',
      '/automations'
    );
  END IF;

  RETURN NEW;
END;
$$;

-- Trigger: dispara APÓS UPDATE do campo plan (só quando plan realmente muda)
DROP TRIGGER IF EXISTS trg_sync_ai_triggers_on_plan_change ON public.organizations;
CREATE TRIGGER trg_sync_ai_triggers_on_plan_change
  AFTER UPDATE OF plan ON public.organizations
  FOR EACH ROW
  WHEN (OLD.plan IS DISTINCT FROM NEW.plan)
  EXECUTE FUNCTION public.sync_ai_triggers_on_plan_change();

-- ── 3. RLS RESTRICTIVE policies ──────────────────────────────────────────────
-- Bloqueia INSERT de ai_qualify_lead com enabled=true em orgs Starter.
-- Com AS RESTRICTIVE: esta policy usa AND com as políticas permissivas existentes.
-- Starter pode criar ai_qualify_lead com enabled=false (nunca executará de qualquer forma).
DROP POLICY IF EXISTS "triggers_ai_qualify_insert_gate" ON public.triggers;
CREATE POLICY "triggers_ai_qualify_insert_gate"
  ON public.triggers
  AS RESTRICTIVE
  FOR INSERT
  WITH CHECK (
    action_type != 'ai_qualify_lead'
    OR enabled = false
    OR (SELECT plan FROM public.organizations WHERE id = org_id) IN ('pro', 'business')
  );

-- Bloqueia UPDATE que tente setar enabled=true em ai_qualify_lead para Starter.
DROP POLICY IF EXISTS "triggers_ai_qualify_update_gate" ON public.triggers;
CREATE POLICY "triggers_ai_qualify_update_gate"
  ON public.triggers
  AS RESTRICTIVE
  FOR UPDATE
  WITH CHECK (
    action_type != 'ai_qualify_lead'
    OR enabled = false
    OR (SELECT plan FROM public.organizations WHERE id = org_id) IN ('pro', 'business')
  );

-- ── 4. Corrige seed_default_triggers ─────────────────────────────────────────
-- Só insere o gatilho de IA se o plano da org permitir.
CREATE OR REPLACE FUNCTION public.seed_default_triggers(p_org_id UUID)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE
  v_plan TEXT;
BEGIN
  -- Só insere se a org ainda não tem NENHUM gatilho (evita duplicar)
  IF EXISTS (SELECT 1 FROM public.triggers WHERE org_id = p_org_id LIMIT 1) THEN
    RETURN;
  END IF;

  -- 1. Novo lead → score base + tag "novo"
  INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
  VALUES (
    p_org_id,
    '🆕 Novo lead — registrar entrada',
    'lead_created',
    '{}',
    'update_score',
    '{"operation":"set","value":"30"}',
    '[
      {"action_type":"update_score","action_payload":{"operation":"set","value":"30"}},
      {"action_type":"add_tag","action_payload":{"tag":"novo"}},
      {"action_type":"add_note","action_payload":{"note":"Lead adicionado ao pipeline."}}
    ]'::jsonb,
    true
  );

  -- 2. Status → Em Contato → tag + nota + score +20
  INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
  VALUES (
    p_org_id,
    '📞 Em Contato — iniciar abordagem',
    'lead_status_changed',
    '{"to_status":"em_contato"}',
    'add_tag',
    '{"tag":"em-abordagem"}',
    '[
      {"action_type":"add_tag","action_payload":{"tag":"em-abordagem"}},
      {"action_type":"remove_tag","action_payload":{"tag":"novo"}},
      {"action_type":"update_score","action_payload":{"operation":"increment","value":"20"}},
      {"action_type":"add_note","action_payload":{"note":"Abordagem iniciada."}}
    ]'::jsonb,
    true
  );

  -- 3. Status → Qualificado → tag + nota + score 100
  INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
  VALUES (
    p_org_id,
    '✅ Qualificado — fechar negócio',
    'lead_status_changed',
    '{"to_status":"qualificado"}',
    'add_tag',
    '{"tag":"cliente"}',
    '[
      {"action_type":"add_tag","action_payload":{"tag":"cliente"}},
      {"action_type":"remove_tag","action_payload":{"tag":"em-abordagem"}},
      {"action_type":"update_score","action_payload":{"operation":"set","value":"100"}},
      {"action_type":"add_note","action_payload":{"note":"Lead qualificado como cliente."}}
    ]'::jsonb,
    true
  );

  -- 4. Status → Descartado → tag + nota + score 0
  INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
  VALUES (
    p_org_id,
    '🗑️ Descartado — encerrar lead',
    'lead_status_changed',
    '{"to_status":"descartado"}',
    'add_tag',
    '{"tag":"descartado"}',
    '[
      {"action_type":"add_tag","action_payload":{"tag":"descartado"}},
      {"action_type":"remove_tag","action_payload":{"tag":"em-abordagem"}},
      {"action_type":"remove_tag","action_payload":{"tag":"novo"}},
      {"action_type":"update_score","action_payload":{"operation":"set","value":"0"}},
      {"action_type":"add_note","action_payload":{"note":"Lead descartado."}}
    ]'::jsonb,
    true
  );

  -- 5. Mensagem recebida → qualificação por IA (APENAS Pro/Business)
  SELECT plan INTO v_plan FROM public.organizations WHERE id = p_org_id;
  IF v_plan IN ('pro', 'business') THEN
    INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
    VALUES (
      p_org_id,
      '🤖 Qualificação automática por IA (WhatsApp)',
      'message_received',
      '{}',
      'ai_qualify_lead',
      '{}',
      '[{"action_type":"ai_qualify_lead","action_payload":{}}]'::jsonb,
      true
    );
  END IF;
END;
$$;
