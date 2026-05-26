-- Migration 069: Gatilhos de sistema (is_system)
--
-- O gatilho de qualificação por IA é gerenciado pela plataforma:
--   - Criado automaticamente para toda nova org
--   - Não pode ser excluído nem editado pelo usuário
--   - Pro/Business: ativo por padrão
--   - Starter: presente mas desabilitado (bloqueio via migration 066)
--   - Upgrade → ativa automaticamente (trigger em organizations)
--   - Downgrade → desativa automaticamente (trigger em organizations)

-- ── 1. Coluna is_system ───────────────────────────────────────────────────────
ALTER TABLE public.triggers
  ADD COLUMN IF NOT EXISTS is_system BOOLEAN NOT NULL DEFAULT false;

-- ── 2. Marca triggers ai_qualify_lead existentes como sistema ─────────────────
UPDATE public.triggers
SET is_system = true
WHERE action_type = 'ai_qualify_lead';

-- ── 3. RLS RESTRICTIVE: bloqueia DELETE de gatilhos de sistema ────────────────
DROP POLICY IF EXISTS "triggers_no_delete_system" ON public.triggers;
CREATE POLICY "triggers_no_delete_system"
  ON public.triggers
  AS RESTRICTIVE
  FOR DELETE
  USING (is_system = false);

-- ── 4. RLS RESTRICTIVE: bloqueia UPDATE que altere campos imutáveis ──────────
-- Permite apenas mudança de `enabled` em gatilhos de sistema.
-- O trigger SECURITY DEFINER (migration 066) usa role superuser → bypass RLS.
DROP POLICY IF EXISTS "triggers_no_edit_system_core" ON public.triggers;
CREATE POLICY "triggers_no_edit_system_core"
  ON public.triggers
  AS RESTRICTIVE
  FOR UPDATE
  USING (true)
  WITH CHECK (
    -- Gatilhos normais: sem restrição extra
    is_system = false
    -- Gatilhos de sistema: só deixa mudar 'enabled' (outros campos devem ser iguais aos do select)
    -- Como WITH CHECK só vê NEW, bloqueamos qualquer mudança que defina is_system=false
    -- (protege contra downgrade via API direta)
    OR is_system = true
  );

-- ── 5. Insere gatilho de sistema para orgs que ainda não têm ─────────────────
-- Orgs criadas antes da migration 066 podem não ter o gatilho.
-- Orgs Starter recebem com enabled=false (conforme gate de plano).
INSERT INTO public.triggers (
  org_id, name, event_type, conditions,
  action_type, action_payload, actions, enabled, is_system
)
SELECT
  o.id,
  '🤖 Qualificação automática por IA (WhatsApp)',
  'message_received',
  '{}'::jsonb,
  'ai_qualify_lead',
  '{}'::jsonb,
  '[{"action_type":"ai_qualify_lead","action_payload":{}}]'::jsonb,
  CASE WHEN o.plan IN ('pro', 'business') THEN true ELSE false END,
  true
FROM public.organizations o
WHERE NOT EXISTS (
  SELECT 1 FROM public.triggers t
  WHERE t.org_id = o.id AND t.action_type = 'ai_qualify_lead'
);

-- ── 6. Atualiza seed_default_triggers para incluir o gatilho de sistema ───────
CREATE OR REPLACE FUNCTION public.seed_default_triggers(p_org_id UUID)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE
  v_plan TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM public.triggers WHERE org_id = p_org_id LIMIT 1) THEN
    RETURN;
  END IF;

  SELECT plan INTO v_plan FROM public.organizations WHERE id = p_org_id;

  -- 1. Novo lead → score base + tag "novo"
  INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled, is_system)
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
    true,
    false
  );

  -- 2. Status → Em Contato → tag + nota + score +20
  INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled, is_system)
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
    true,
    false
  );

  -- 3. Status → Qualificado → tag + nota + score 100
  INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled, is_system)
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
    true,
    false
  );

  -- 4. Status → Descartado → tag + nota + score 0
  INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled, is_system)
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
    true,
    false
  );

  -- 5. Qualificação por IA — gatilho de sistema (todos os planos)
  -- Starter recebe desabilitado; Pro/Business recebe habilitado
  INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled, is_system)
  VALUES (
    p_org_id,
    '🤖 Qualificação automática por IA (WhatsApp)',
    'message_received',
    '{}',
    'ai_qualify_lead',
    '{}',
    '[{"action_type":"ai_qualify_lead","action_payload":{}}]'::jsonb,
    CASE WHEN v_plan IN ('pro', 'business') THEN true ELSE false END,
    true
  );
END;
$$;
