-- Migration 125: Converter partial index em constraint nomeada para compatibilidade com PostgREST
--
-- Problema: advance-sequence usa upsert com onConflict:'campaign_id,lead_id,step_id'
-- PostgREST gera ON CONFLICT (campaign_id, lead_id, step_id) DO NOTHING — o PostgreSQL
-- exige uma constraint regular (não partial) para resolver o conflict target sem cláusula WHERE.
-- O índice parcial uq_campaign_recipients_step (WHERE step_id IS NOT NULL) não é resolvido
-- pelo PostgREST, causando erro "there is no unique or exclusion constraint matching the
-- ON CONFLICT specification" em runtime — a sequência nunca avança.
--
-- Solução: substituir o partial index por uma constraint regular.
-- Para step_id IS NULL: NULL != NULL em SQL, então a constraint regular não bloqueia
-- duplicatas de raiz — continuamos usando o partial index uq_campaign_recipients_root.
-- Para step_id IS NOT NULL: a constraint regular funciona corretamente e é resolvida
-- pelo PostgREST via inferência de conflict target.

DROP INDEX IF EXISTS uq_campaign_recipients_step;

ALTER TABLE public.campaign_recipients
  ADD CONSTRAINT uq_campaign_recipients_step
  UNIQUE (campaign_id, lead_id, step_id);
