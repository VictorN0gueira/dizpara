-- INCIDENTE EM PRODUÇÃO (2026-08-01): send-whatsapp e send-email pararam de
-- disparar campanhas — todo claim_campaign_recipients() falhava com
-- PGRST203 "Could not choose the best candidate function".
--
-- Causa raiz: 4 sobrecargas de claim_campaign_recipients acumuladas em
-- migrations sucessivas (2, 3, 4 e 6 parâmetros) que nunca dropou a versão
-- anterior ao adicionar parâmetros novos. A versão de 6 parâmetros tem
-- DEFAULT NULL nos 2 últimos (p_daily_limit, p_today) — uma chamada com
-- exatamente os 4 primeiros parâmetros nomeados (send-whatsapp:1883, modo
-- legado de instância única) passa a bater em DUAS funções candidatas (a de
-- 4 params e a de 6 com defaults), e o PostgREST não consegue escolher.
--
-- As versões antigas (2/3/4 params) também são estritamente INFERIORES: a
-- de 4 params (confirmado via pg_get_functiondef) recebe p_step_id e
-- p_instance_id mas NUNCA os usa no WHERE — filtro morto, bug real — e
-- nenhuma das 3 antigas verifica ownership via my_org_id() como a de 6
-- params faz. Mantemos só a versão de 6 params (mais completa e correta) e
-- dropamos as 3 obsoletas — os únicos 3 call sites reais no repo
-- (send-email:495 com 3 params, send-whatsapp:1127 com 6, send-whatsapp:1883
-- com 4) continuam funcionando sem nenhuma mudança de código: com uma única
-- função remanescente, qualquer subconjunto de parâmetros nomeados resolve
-- sem ambiguidade via DEFAULT.

DROP FUNCTION IF EXISTS public.claim_campaign_recipients(uuid, integer);
DROP FUNCTION IF EXISTS public.claim_campaign_recipients(uuid, integer, uuid);
DROP FUNCTION IF EXISTS public.claim_campaign_recipients(uuid, integer, uuid, uuid);
