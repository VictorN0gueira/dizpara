-- ─────────────────────────────────────────────────────────────────────────────
-- 159: Endurecimento da RLS de triggers de sistema
--
-- ACHADO MÉDIO (auditoria 2026-06-08):
--   triggers_no_edit_system_core foi criada na migration 069 com a intenção de
--   impedir edição de campos imutáveis em system triggers. Porém a cláusula
--   WITH CHECK (is_system = false OR is_system = true) é sempre TRUE —
--   não restringe nada de fato. Um admin de qualquer plano poderia chamar a
--   Supabase API diretamente e alterar name, event_type, action_type etc. de
--   um system trigger da própria org.
--
-- FIX:
--   Substituir WITH CHECK (sempre-true) por USING (is_system = false).
--   Com isso, a policy RESTRICTIVE torna invisível para UPDATE qualquer linha
--   onde is_system = true — a linha simplesmente não é selecionável para UPDATE.
--
--   O único caminho para alterar system triggers continua sendo via funções
--   SECURITY DEFINER (set_system_trigger_paused, sync_ai_triggers_on_plan_change),
--   que ignoram RLS por design — exatamente o comportamento correto.
--
-- Impacto nos fluxos existentes:
--   • pauseSystemMutation → usa RPC set_system_trigger_paused (SECURITY DEFINER) → OK
--   • sync_ai_triggers_on_plan_change → SECURITY DEFINER → OK
--   • toggleMutation (Automations.tsx) → só executa em is_system=false → OK
-- ─────────────────────────────────────────────────────────────────────────────

DROP POLICY IF EXISTS "triggers_no_edit_system_core" ON public.triggers;

CREATE POLICY "triggers_no_edit_system_core"
  ON public.triggers
  AS RESTRICTIVE
  FOR UPDATE
  -- USING filtra quais linhas podem ser selecionadas para UPDATE.
  -- is_system=true → linha invisível para UPDATE via PostgREST/authenticated.
  -- Funções SECURITY DEFINER ignoram RLS e continuam funcionando.
  USING (is_system = false);
