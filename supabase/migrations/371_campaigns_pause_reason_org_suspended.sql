-- Ultimate Code Review — Fase 5.2 (ALTO), parte 2: suspender uma org não
-- pausava as campanhas em andamento.
--
-- suspendOrg (admin-actions) só gravava organizations.suspended_at/reason —
-- campanhas com status='enviando'/'agendada' continuavam nesse status.
-- send-whatsapp/send-email já foram corrigidos (mesmo achado, parte 1) pra
-- checar assinatura ativa mesmo em chamadas de service_role/cron, então
-- nenhuma mensagem nova é enviada — mas a campanha ficava reagendando a
-- cada 5 min pra sempre (auto-resume-campaigns/index.ts:169), sem nunca
-- avisar o dono do porquê, e sem parar de tentar.
--
-- Este migration só alarga o CHECK de pause_reason pra aceitar
-- 'org_suspended' — usado pelo admin-actions:suspendOrg (edição separada,
-- fora do banco) pra pausar de forma explícita e identificável. Reusar um
-- valor existente ('user'/'error') confundiria o dono da campanha sobre o
-- motivo real; 'org_suspended' nunca é tocado pelas rotinas de auto-resume
-- (que só filtram por 'rate_limit'/'daily_limit'), então a campanha fica
-- parada até uma ação explícita — não é reativada automaticamente ao
-- desuspender a org (decisão deliberada: evitar disparar de uma vez um
-- backlog acumulado durante a suspensão sem controle do dono).

ALTER TABLE public.campaigns
  DROP CONSTRAINT IF EXISTS campaigns_pause_reason_check;

ALTER TABLE public.campaigns
  ADD CONSTRAINT campaigns_pause_reason_check
  CHECK (pause_reason IS NULL OR pause_reason IN (
    'user', 'daily_limit', 'rate_limit', 'error', 'no_engagement', 'org_suspended'
  ));
