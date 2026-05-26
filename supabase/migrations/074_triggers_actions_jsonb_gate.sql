-- Migration 074: Fecha lacuna de segurança no campo `actions` JSONB da tabela triggers.
--
-- PROBLEMA (auditoria 2026-05-26):
--   As policies RESTRICTIVE de migration 066 checam apenas a coluna `action_type`,
--   não o array JSONB `actions`. Um usuário Starter podia fazer:
--
--     UPDATE triggers SET actions = '[{"action_type":"ai_qualify_lead","action_payload":{}}]'
--     WHERE id = <meu_trigger_send_whatsapp>
--
--   A policy não bloqueava porque action_type='send_whatsapp' (coluna) ≠ 'ai_qualify_lead'.
--   O runtime plan check em actionAiQualifyLead bloqueava a execução de qualquer forma,
--   mas a camada RLS ficava com a lacuna.
--
-- FIX: Recria as policies INSERT e UPDATE incluindo verificação no JSONB actions.
--   Um Starter não pode inserir NEM atualizar um trigger cujo array `actions`
--   contenha uma entrada com action_type='ai_qualify_lead' e enabled=true.

-- ── INSERT gate (recria incluindo verificação de actions JSONB) ───────────────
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
      OR (SELECT plan FROM public.organizations WHERE id = org_id) IN ('pro', 'business')
    )
    AND
    -- Condição 2: array actions JSONB não pode conter ai_qualify_lead com enabled=true
    (
      NOT (
        enabled = true
        AND actions @> '[{"action_type":"ai_qualify_lead"}]'::jsonb
      )
      OR (SELECT plan FROM public.organizations WHERE id = org_id) IN ('pro', 'business')
    )
  );

-- ── UPDATE gate (recria incluindo verificação de actions JSONB) ──────────────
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
      OR (SELECT plan FROM public.organizations WHERE id = org_id) IN ('pro', 'business')
    )
    AND
    -- Condição 2: array actions JSONB não pode conter ai_qualify_lead com enabled=true
    (
      NOT (
        enabled = true
        AND actions @> '[{"action_type":"ai_qualify_lead"}]'::jsonb
      )
      OR (SELECT plan FROM public.organizations WHERE id = org_id) IN ('pro', 'business')
    )
  );
