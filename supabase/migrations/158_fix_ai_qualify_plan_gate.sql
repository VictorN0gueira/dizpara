-- ─────────────────────────────────────────────────────────────────────────────
-- 158: Corrige gate de plano para qualificação por IA
--
-- Regra de negócio correcta:
--   basico              → SEM acesso à IA qualificadora (0 tokens)
--   inicial/pro/business → COM acesso (100 / 500 / 5000 tokens/semana)
--
-- Bugs encontrados e corrigidos (auditoria 2026-06-08):
--
-- BUG A — RLS bloqueia 'inicial' de habilitar ai_qualify_lead       🔴 CRÍTICO
--   migrations 066 e 074 verificam apenas IN ('pro','business').
--   Desde migration 099, 'inicial' tem cota de 100/semana mas a policy
--   RESTRICTIVA impedia enabled=true nesse plano silenciosamente.
--
-- BUG B — sync_ai_triggers_on_plan_change inverte a lógica           🔴 CRÍTICO
--   A função desabilitava o trigger quando NEW.plan='inicial',
--   tratando 'inicial' como plano sem IA. Correto: apenas 'basico'
--   não tem IA.
--
-- BUG C — seed_default_triggers omitia 'inicial'                     🟠 ALTO
--   Orgs criadas diretamente no plano 'inicial' não recebiam o
--   trigger de sistema do qualificador.
--
-- ONE-TIME FIX — Re-habilitar triggers para orgs 'inicial' existentes
--   Corrige estado do banco afetado pelos bugs A e B.
-- ─────────────────────────────────────────────────────────────────────────────


-- ═══════════════════════════════════════════════════════════════════════════
-- BUG A: Recriar RLS policies incluindo 'inicial' como plano com IA
--   (cobre coluna action_type legada E o array JSONB actions)
-- ═══════════════════════════════════════════════════════════════════════════

DROP POLICY IF EXISTS "triggers_ai_qualify_insert_gate" ON public.triggers;
CREATE POLICY "triggers_ai_qualify_insert_gate"
  ON public.triggers
  AS RESTRICTIVE
  FOR INSERT
  WITH CHECK (
    -- Condição 1: coluna action_type (legado)
    (
      action_type != 'ai_qualify_lead'
      OR enabled = false
      OR (SELECT plan FROM public.organizations WHERE id = org_id)
           IN ('inicial', 'pro', 'business')
    )
    AND
    -- Condição 2: array actions JSONB
    (
      NOT (
        enabled = true
        AND actions @> '[{"action_type":"ai_qualify_lead"}]'::jsonb
      )
      OR (SELECT plan FROM public.organizations WHERE id = org_id)
           IN ('inicial', 'pro', 'business')
    )
  );

DROP POLICY IF EXISTS "triggers_ai_qualify_update_gate" ON public.triggers;
CREATE POLICY "triggers_ai_qualify_update_gate"
  ON public.triggers
  AS RESTRICTIVE
  FOR UPDATE
  WITH CHECK (
    -- Condição 1: coluna action_type (legado)
    (
      action_type != 'ai_qualify_lead'
      OR enabled = false
      OR (SELECT plan FROM public.organizations WHERE id = org_id)
           IN ('inicial', 'pro', 'business')
    )
    AND
    -- Condição 2: array actions JSONB
    (
      NOT (
        enabled = true
        AND actions @> '[{"action_type":"ai_qualify_lead"}]'::jsonb
      )
      OR (SELECT plan FROM public.organizations WHERE id = org_id)
           IN ('inicial', 'pro', 'business')
    )
  );


-- ═══════════════════════════════════════════════════════════════════════════
-- BUG B: Corrigir sync_ai_triggers_on_plan_change
--   Regra: basico = sem IA; inicial/pro/business = com IA.
--   Transições entre inicial/pro/business não alteram estado do trigger.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.sync_ai_triggers_on_plan_change()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Downgrade para básico → desabilita o qualificador imediatamente
  IF NEW.plan = 'basico' AND OLD.plan IN ('inicial', 'pro', 'business') THEN
    UPDATE public.triggers
       SET enabled = false
     WHERE org_id        = NEW.id
       AND action_type   = 'ai_qualify_lead';

  -- Upgrade de básico para plano com IA → reabilita e notifica
  ELSIF OLD.plan = 'basico' AND NEW.plan IN ('inicial', 'pro', 'business') THEN
    UPDATE public.triggers
       SET enabled = true
     WHERE org_id        = NEW.id
       AND action_type   = 'ai_qualify_lead';

    INSERT INTO public.notifications (org_id, title, body, type, link)
    VALUES (
      NEW.id,
      '🤖 Qualificação por IA agora disponível!',
      'Seu plano foi atualizado. Acesse Automações — a qualificação automática de leads por IA já está ativa.',
      'success',
      '/automations'
    );
  END IF;

  RETURN NEW;
END;
$$;

-- O trigger já existe (migration 066); apenas recria para garantir a nova função
DROP TRIGGER IF EXISTS trg_sync_ai_triggers_on_plan_change ON public.organizations;
CREATE TRIGGER trg_sync_ai_triggers_on_plan_change
  AFTER UPDATE OF plan ON public.organizations
  FOR EACH ROW
  WHEN (OLD.plan IS DISTINCT FROM NEW.plan)
  EXECUTE FUNCTION public.sync_ai_triggers_on_plan_change();


-- ═══════════════════════════════════════════════════════════════════════════
-- BUG C: Corrigir seed_default_triggers — criar trigger de IA para 'inicial'
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.seed_default_triggers(p_org_id UUID)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE
  v_plan TEXT;
BEGIN
  -- Idempotente: sai se a org já tem qualquer trigger
  IF EXISTS (SELECT 1 FROM public.triggers WHERE org_id = p_org_id LIMIT 1) THEN
    RETURN;
  END IF;

  -- 1. Novo lead → score base + tag "novo"
  INSERT INTO public.triggers
    (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
  VALUES (
    p_org_id,
    '🆕 Novo lead — registrar entrada',
    'lead_created', '{}', 'update_score',
    '{"operation":"set","value":"30"}',
    '[
      {"action_type":"update_score","action_payload":{"operation":"set","value":"30"}},
      {"action_type":"add_tag","action_payload":{"tag":"novo"}},
      {"action_type":"add_note","action_payload":{"note":"Lead adicionado ao pipeline."}}
    ]'::jsonb,
    true
  );

  -- 2. Status → Em Contato
  INSERT INTO public.triggers
    (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
  VALUES (
    p_org_id,
    '📞 Em Contato — iniciar abordagem',
    'lead_status_changed', '{"to_status":"em_contato"}', 'add_tag',
    '{"tag":"em-abordagem"}',
    '[
      {"action_type":"add_tag","action_payload":{"tag":"em-abordagem"}},
      {"action_type":"remove_tag","action_payload":{"tag":"novo"}},
      {"action_type":"update_score","action_payload":{"operation":"increment","value":"20"}},
      {"action_type":"add_note","action_payload":{"note":"Abordagem iniciada."}}
    ]'::jsonb,
    true
  );

  -- 3. Status → Qualificado
  INSERT INTO public.triggers
    (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
  VALUES (
    p_org_id,
    '✅ Qualificado — fechar negócio',
    'lead_status_changed', '{"to_status":"qualificado"}', 'add_tag',
    '{"tag":"cliente"}',
    '[
      {"action_type":"add_tag","action_payload":{"tag":"cliente"}},
      {"action_type":"remove_tag","action_payload":{"tag":"em-abordagem"}},
      {"action_type":"update_score","action_payload":{"operation":"set","value":"100"}},
      {"action_type":"add_note","action_payload":{"note":"Lead qualificado como cliente."}}
    ]'::jsonb,
    true
  );

  -- 4. Status → Descartado
  INSERT INTO public.triggers
    (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
  VALUES (
    p_org_id,
    '🗑️ Descartado — encerrar lead',
    'lead_status_changed', '{"to_status":"descartado"}', 'add_tag',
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

  -- 5. Qualificador de IA — para inicial, pro e business (CORRIGIDO: inclui 'inicial')
  SELECT plan INTO v_plan FROM public.organizations WHERE id = p_org_id;
  IF v_plan IN ('inicial', 'pro', 'business') THEN
    INSERT INTO public.triggers
      (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled, is_system)
    VALUES (
      p_org_id,
      '🤖 Qualificação automática por IA (WhatsApp)',
      'message_received', '{}', 'ai_qualify_lead', '{}',
      '[{"action_type":"ai_qualify_lead","action_payload":{}}]'::jsonb,
      true,
      true
    );
  END IF;
END;
$$;


-- ═══════════════════════════════════════════════════════════════════════════
-- ONE-TIME FIX: Re-habilitar triggers para orgs existentes no plano 'inicial'
--   Afetadas pelos bugs A e B de migrações anteriores.
-- ═══════════════════════════════════════════════════════════════════════════

UPDATE public.triggers
   SET enabled = true
 WHERE action_type = 'ai_qualify_lead'
   AND is_system   = true
   AND enabled     = false
   AND org_id IN (
     SELECT id FROM public.organizations WHERE plan = 'inicial'
   );
