-- Migration 062: Automações padrão para toda conta nova (e retroativas para existentes)
--
-- Problema: usuário novo abre Automações e vê "Nenhum gatilho criado".
-- Não sabe o que fazer, não entende o valor do sistema.
--
-- Solução: toda org recebe automaticamente 4 gatilhos prontos que funcionam
-- sem nenhuma configuração de WhatsApp, e-mail ou serviço externo.
-- O usuário pode editar, desativar ou deletar quando quiser.
--
-- Gatilhos criados:
--   1. Novo lead → score base (30) + tag "novo"
--   2. Status → Em Contato → tag "em-abordagem" + nota + score +20
--   3. Status → Convertido → tag "cliente" + nota + score 100
--   4. Status → Descartado → tag "descartado" + nota + score 0

-- ── Função que insere os gatilhos padrão para uma org ────────────────────────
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

  -- 3. Status → Convertido → tag + nota + score 100
  INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
  VALUES (
    p_org_id,
    '✅ Convertido — fechar negócio',
    'lead_status_changed',
    '{"to_status":"convertido"}',
    'add_tag',
    '{"tag":"cliente"}',
    '[
      {"action_type":"add_tag","action_payload":{"tag":"cliente"}},
      {"action_type":"remove_tag","action_payload":{"tag":"em-abordagem"}},
      {"action_type":"update_score","action_payload":{"operation":"set","value":"100"}},
      {"action_type":"add_note","action_payload":{"note":"Lead convertido em cliente."}}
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
END;
$$;

-- ── Trigger: toda nova org recebe os gatilhos padrão ─────────────────────────
CREATE OR REPLACE FUNCTION public.on_org_created_seed_triggers()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.seed_default_triggers(NEW.id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_org_created_default_triggers ON public.organizations;
CREATE TRIGGER on_org_created_default_triggers
  AFTER INSERT ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.on_org_created_seed_triggers();

-- ── Retroativo: seed para orgs existentes sem nenhum gatilho ────────────────
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT id FROM public.organizations
    WHERE id NOT IN (SELECT DISTINCT org_id FROM public.triggers)
  LOOP
    PERFORM public.seed_default_triggers(r.id);
  END LOOP;
END;
$$;
