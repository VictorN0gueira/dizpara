-- Corrige trigger_type em flow_automations: adiciona prefixo "trigger_" que foi
-- removido erroneamente durante o save (FlowEditor.tsx usava .replace('trigger_', '')).
-- Agora o código salva o tipo completo do nó (ex: trigger_lead_created) para que
-- flow-processor possa fazer o match exato com o que trigger-processor envia.

UPDATE public.flow_automations
SET trigger_type = 'trigger_' || trigger_type
WHERE trigger_type IS NOT NULL
  AND trigger_type NOT LIKE 'trigger_%';
