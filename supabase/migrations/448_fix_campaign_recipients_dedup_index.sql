-- 448_fix_campaign_recipients_dedup_index.sql
--
-- A migration 124_sequence_critical_fixes.sql pretendia substituir o índice
-- único não-parcial "campaign_recipients_dedup" (criado em 001_initial.sql:159)
-- por dois índices parciais: uq_campaign_recipients_root (WHERE step_id IS NULL)
-- e uq_campaign_recipients_step (WHERE step_id IS NOT NULL). Mas a 124 dropou
-- "campaign_recipients_campaign_id_lead_id_key" (nome de CONSTRAINT) em vez de
-- "campaign_recipients_dedup" (nome do ÍNDICE real). Verificado ao vivo em
-- produção em 2026-08-12: o índice antigo sobreviveu.
--
-- Consequência: o mesmo lead não pode aparecer em (campaign_id, lead_id) mais
-- de uma vez em NENHUM step -- inclusive quando step_id difere. Uma campanha de
-- sequência que tenta inserir o lead X no step 2 depois de já tê-lo no step 1
-- falha silenciosamente porque advance-sequence usa
-- upsert({ignoreDuplicates:true}), e o ON CONFLICT DO NOTHING engole o erro.
-- Nunca estourou porque produção tem 0 campanhas de sequência hoje
-- (pré-lançamento). Bloquearia toda sequência recorrente.

DROP INDEX IF EXISTS public.campaign_recipients_dedup;
