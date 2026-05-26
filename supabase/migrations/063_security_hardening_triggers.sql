-- Migration 063: Security hardening — funções de trigger
--
-- Fix 1: seed_default_triggers sem SECURITY DEFINER permitia que usuário
--   autenticado chamasse SELECT public.seed_default_triggers('org-alheia').
--   A RLS bloquearia o INSERT, mas é má prática expor a função publicamente.
--   Fix: adicionar SECURITY DEFINER + REVOKE para autenticados.
--
-- Fix 2: on_org_created_seed_triggers também precisa de SECURITY DEFINER
--   para garantir que o trigger AFTER INSERT ON organizations rode com
--   privilégios suficientes em qualquer configuração futura.

-- ── Recria seed_default_triggers com SECURITY DEFINER ────────────────────────
CREATE OR REPLACE FUNCTION public.seed_default_triggers(p_org_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- Valida que a org existe
  IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = p_org_id) THEN
    RAISE EXCEPTION 'Organization % does not exist', p_org_id;
  END IF;

  -- Só insere se a org ainda não tem NENHUM gatilho (evita duplicar)
  IF EXISTS (SELECT 1 FROM public.triggers WHERE org_id = p_org_id LIMIT 1) THEN
    RETURN;
  END IF;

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

-- Revoga execução pública — só chamável internamente (pelo trigger)
REVOKE EXECUTE ON FUNCTION public.seed_default_triggers(UUID) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.seed_default_triggers(UUID) FROM authenticated;

-- ── Recria on_org_created_seed_triggers com SECURITY DEFINER ─────────────────
CREATE OR REPLACE FUNCTION public.on_org_created_seed_triggers()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.seed_default_triggers(NEW.id);
  RETURN NEW;
END;
$$;
