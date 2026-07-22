-- Migration 273: Dedup de grupo por step, compatível com upsert do advance-sequence
--
-- Contexto: para habilitar grupos de WhatsApp em Sequência Multicanal, o
-- advance-sequence precisa inserir uma linha nova em campaign_recipients por
-- grupo a cada step que ele avança (mesmo padrão já usado para lead, via
-- uq_campaign_recipients_root/uq_campaign_recipients_step, migrations 124/125).
--
-- O índice idx_campaign_recipients_group_dedup (migration 270) cobre só o
-- caso raiz (step_id IS NULL) — ele nem sabia que step_id existia, porque
-- sequência+grupo ainda não era suportado. Sem separar por step_id, inserir
-- o mesmo grupo no step 2 colidiria com a linha do step 1 (mesmo
-- campaign_id+group_jid), quebrando o avanço da sequência.
--
-- Mesma lição da migration 125: PostgREST resolve onConflict só contra
-- CONSTRAINT regular (sem WHERE), não contra índice parcial — por isso o
-- caso "step" abaixo é uma constraint normal (NULL em group_jid nunca colide
-- entre linhas de lead, então não precisa de WHERE pra proteger lead).
-- O caso "raiz" continua índice parcial (só usado em INSERT direto no
-- onSubmit do frontend, nunca em upsert, então não precisa ser resolvível
-- por onConflict do PostgREST).

DROP INDEX IF EXISTS idx_campaign_recipients_group_dedup;

CREATE UNIQUE INDEX IF NOT EXISTS uq_campaign_recipients_group_root
  ON public.campaign_recipients (campaign_id, group_jid)
  WHERE group_jid IS NOT NULL AND step_id IS NULL;

ALTER TABLE public.campaign_recipients
  ADD CONSTRAINT uq_campaign_recipients_group_step
  UNIQUE (campaign_id, group_jid, step_id);
