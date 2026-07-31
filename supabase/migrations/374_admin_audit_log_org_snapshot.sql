-- Ultimate Code Review — Fase 5.10 (MÉDIO): admin_audit_log.target_org_id é
-- ON DELETE SET NULL (migration 025). deleteOrg grava o audit ANTES de
-- apagar a org (pra FK ainda existir no INSERT), mas o próprio DELETE que
-- vem em seguida dispara o SET NULL em TODA linha de audit que referenciava
-- aquela org — inclusive a que acabou de registrar a própria exclusão.
-- getOrgAuditLog filtra por `target_org_id = orgId`: depois do cascade,
-- nenhuma linha bate mais — o histórico de auditoria fica inalcançável
-- justamente da org que foi excluída, o caso onde mais importa conseguir
-- investigar depois.
--
-- Fix: coluna extra `target_org_id_snapshot`, preenchida uma vez no INSERT
-- (trigger) e nunca mais tocada — não tem FK, não sofre cascade nenhum.
-- getOrgAuditLog passa a filtrar por ela em vez da coluna com FK.

ALTER TABLE public.admin_audit_log
  ADD COLUMN IF NOT EXISTS target_org_id_snapshot uuid;

UPDATE public.admin_audit_log
  SET target_org_id_snapshot = target_org_id
  WHERE target_org_id_snapshot IS NULL AND target_org_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.snapshot_admin_audit_target_org()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.target_org_id_snapshot IS NULL THEN
    NEW.target_org_id_snapshot := NEW.target_org_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS admin_audit_log_snapshot_org ON public.admin_audit_log;
CREATE TRIGGER admin_audit_log_snapshot_org
  BEFORE INSERT ON public.admin_audit_log
  FOR EACH ROW EXECUTE FUNCTION public.snapshot_admin_audit_target_org();

CREATE INDEX IF NOT EXISTS admin_audit_target_org_snapshot_idx
  ON public.admin_audit_log(target_org_id_snapshot, created_at DESC);
