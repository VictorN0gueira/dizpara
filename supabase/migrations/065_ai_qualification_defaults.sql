-- Migration 065: Automação padrão de qualificação por IA
--
-- 1. Insere o trigger ai_qualify_lead para todas as orgs que ainda não o têm
-- 2. Corrige seed_default_triggers: usa 'qualificado' (migration 064) e inclui ai_qualify_lead

-- ── 1. Insere ai_qualify_lead para orgs existentes ───────────────────────────
INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
SELECT
  o.id,
  '🤖 Qualificação automática por IA (WhatsApp)',
  'message_received',
  '{}'::jsonb,
  'ai_qualify_lead',
  '{}'::jsonb,
  '[{"action_type": "ai_qualify_lead", "action_payload": {}}]'::jsonb,
  true
FROM public.organizations o
WHERE NOT EXISTS (
  SELECT 1 FROM public.triggers t
   WHERE t.org_id = o.id
     AND t.action_type = 'ai_qualify_lead'
);

-- ── 2. Atualiza seed_default_triggers para novas orgs ────────────────────────
-- Corrige: 'convertido' → 'qualificado' (migration 064) e adiciona ai_qualify_lead
CREATE OR REPLACE FUNCTION public.seed_default_triggers(p_org_id UUID)
RETURNS VOID LANGUAGE plpgsql AS $$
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

  -- 5. Mensagem recebida → qualificação automática por IA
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
END;
$$;
