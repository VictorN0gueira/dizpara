-- Migration 269: Corrige duplo-encoding UTF-8 nos gatilhos padrão
--
-- Problema: a função seed_default_triggers (criada na migration 062 e
-- reimplantada em 066/158) foi corrompida no momento de cada deploy manual
-- via SSH — os 4 emojis/acentos dos gatilhos padrão originais ficaram com
-- duplo-encoding (bytes UTF-8 interpretados como Latin-1 e re-codificados).
-- O 5º gatilho (qualificação por IA), adicionado depois, não foi afetado.
--
-- Isso corrompe toda org nova (via trigger on_org_created_default_triggers)
-- e já corrompeu os 4 gatilhos das orgs existentes que os receberam.
--
-- Esta migration: (1) reimplanta a função com o texto correto, byte-exato
-- ao arquivo da migration 158 (nunca corrigido corrompido no git, só no
-- deploy); (2) corrige os registros já inseridos nas orgs existentes.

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

  -- 5. Qualificador de IA — para inicial, pro e business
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

-- Corrige os 4 registros já inseridos com texto corrompido (identificados
-- por id nesta sessão de investigação — mesmas 4 orgs/linhas afetadas,
-- update pontual por chave primária, nunca por LIKE/regex amplo).
UPDATE public.triggers SET name = '🆕 Novo lead — registrar entrada'
  WHERE id = 'e19d39f4-0b2e-4589-81f0-73b20c3de0dc';
UPDATE public.triggers SET name = '📞 Em Contato — iniciar abordagem'
  WHERE id = '9c6ac5f1-5f97-40b1-a28d-62ef36de2a6f';
UPDATE public.triggers SET name = '✅ Qualificado — fechar negócio'
  WHERE id = '90f749db-329b-4a23-8614-77eab7ce7541';
UPDATE public.triggers SET name = '🗑️ Descartado — encerrar lead'
  WHERE id = 'f0b02550-4c2a-4cbc-9c9d-199665f63965';
