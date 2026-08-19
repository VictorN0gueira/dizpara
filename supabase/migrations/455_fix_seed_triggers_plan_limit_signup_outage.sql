-- ─────────────────────────────────────────────────────────────────────────────
-- 455: CRÍTICO — corrige apagão de cadastro (signup e admin-actions falhando
-- com "Database error creating new user")
--
-- CAUSA RAIZ (confirmada ao vivo via POST direto em /auth/v1/signup):
--   {"code":"23514","hint":"plan_limit_exceeded:triggers"}
--
-- seed_default_triggers() (migration 062, atualizada em 269) insere 4
-- gatilhos de onboarding NÃO-sistema ("Novo lead", "Em Contato",
-- "Qualificado", "Descartado") pra TODA org nova, via trigger AFTER INSERT
-- em organizations — disparado dentro da MESMA transação de handle_new_user()
-- no INSERT de auth.users.
--
-- A migration 417 (2026-08-01) adicionou enforce_triggers_limit() (BEFORE
-- INSERT em public.triggers), com limite de 1 gatilho NÃO-sistema pro plano
-- básico — sem saber que seed_default_triggers já insere 4 por padrão. O
-- 2º INSERT do seed já viola o limite, aborta a transação inteira, e o
-- signup inteiro falha — TODO cadastro novo no plano básico (o único plano
-- que handle_new_user cria pra signup normal) está quebrado desde então.
-- Mesma causa raiz atinge admin-actions (createUser também dispara
-- handle_new_user via INSERT em auth.users).
--
-- FIX: gatilhos semeados no onboarding não devem contar pro limite de
-- gatilhos CRIADOS PELO USUÁRIO — mas também não devem virar `is_system`
-- (isso os tornaria não-editáveis/não-excluíveis pro usuário, ver
-- Automations.tsx:1572, um comportamento diferente e não pedido). Nova
-- coluna `is_seed_default` resolve isso sem tocar a semântica de is_system.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.triggers
  ADD COLUMN IF NOT EXISTS is_seed_default boolean NOT NULL DEFAULT false;

-- Backfill: orgs já existentes cujos 4 gatilhos de onboarding batem
-- exatamente nome+evento+ação do seed (colisão com gatilho real de usuário
-- é praticamente impossível com essa combinação tripla).
UPDATE public.triggers
SET is_seed_default = true
WHERE is_system = false
  AND (
    (name = '🆕 Novo lead — registrar entrada' AND event_type = 'lead_created' AND action_type = 'update_score')
    OR (name = '📞 Em Contato — iniciar abordagem' AND event_type = 'lead_status_changed' AND action_type = 'add_tag')
    OR (name = '✅ Qualificado — fechar negócio' AND event_type = 'lead_status_changed' AND action_type = 'add_tag')
    OR (name = '🗑️ Descartado — encerrar lead' AND event_type = 'lead_status_changed' AND action_type = 'add_tag')
  );

-- seed_default_triggers(): mesmo corpo da migration 269, só marcando os 4
-- gatilhos padrão com is_seed_default = true (o 5º, ai_qualify_lead, já é
-- is_system = true e segue isento por esse caminho, sem mudança).
CREATE OR REPLACE FUNCTION public.seed_default_triggers(p_org_id UUID)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE
  v_plan TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM public.triggers WHERE org_id = p_org_id LIMIT 1) THEN
    RETURN;
  END IF;

  INSERT INTO public.triggers
    (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled, is_seed_default)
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
    true,
    true
  );

  INSERT INTO public.triggers
    (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled, is_seed_default)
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
    true,
    true
  );

  INSERT INTO public.triggers
    (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled, is_seed_default)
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
    true,
    true
  );

  INSERT INTO public.triggers
    (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled, is_seed_default)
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
    true,
    true
  );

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

-- enforce_triggers_limit(): mesmo corpo da 417, isentando is_seed_default
-- (tanto do bypass de checagem quanto da contagem) do mesmo jeito que
-- is_system já era isento.
CREATE OR REPLACE FUNCTION public.enforce_triggers_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_plan  text;
  v_count integer;
  v_limit integer;
BEGIN
  IF NEW.is_system THEN
    RETURN NEW;
  END IF;

  IF NEW.is_seed_default THEN
    RETURN NEW;
  END IF;

  SELECT o.plan INTO v_plan
  FROM public.organizations o
  WHERE o.id = NEW.org_id
  FOR SHARE;

  IF v_plan IS NULL THEN
    RETURN NEW;
  END IF;

  v_limit := plan_resource_limit(v_plan, 'triggers');

  SELECT COUNT(*) INTO v_count
  FROM public.triggers
  WHERE org_id = NEW.org_id
    AND is_system = false
    AND is_seed_default = false;

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % gatilho(s) atingido para o plano %', v_limit, v_plan
      USING ERRCODE = 'check_violation',
            HINT    = 'plan_limit_exceeded:triggers';
  END IF;

  RETURN NEW;
END;
$$;
