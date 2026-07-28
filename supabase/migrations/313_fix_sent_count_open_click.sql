-- Fase 2.1 da auditoria completa (2026-07-28): campaigns_update_counts
-- (migration 001) e campaign_steps_update_counts (migration 128) só contam
-- status='enviado' em sent_count/total_sent. Mas track/index.ts move o
-- recipient pra 'abriu' ou 'clicou' assim que o lead abre o e-mail/clica num
-- link — o que faz sent_count/total_sent DIMINUIR na frente do usuário
-- conforme a campanha é lida, em vez de só crescer. Todas as outras RPCs do
-- projeto já tratam ('enviado','abriu','clicou') como o mesmo "balde" de
-- enviado com sucesso (ex.: 045_campaign_open_click_counts.sql,
-- 203_instance_stats_rpc.sql) — só esses dois triggers ficaram pra trás.
--
-- De quebra: as duas funções faziam 2 subqueries COUNT(*) separadas (uma pra
-- sent, uma pra failed) a cada linha atualizada. Uma única agregação com
-- FILTER faz o mesmo trabalho em 1 scan em vez de 2 — mantém o modelo
-- "recontar do zero a cada mudança" (autocorretivo, sem risco de drift de
-- contador incremental), só mais barato por chamada.

CREATE OR REPLACE FUNCTION public.campaigns_update_counts()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status != NEW.status THEN
    UPDATE public.campaigns c
    SET
      sent_count   = counts.sent_count,
      failed_count = counts.failed_count
    FROM (
      SELECT
        COUNT(*) FILTER (WHERE status IN ('enviado', 'abriu', 'clicou')) AS sent_count,
        COUNT(*) FILTER (WHERE status = 'falhou') AS failed_count
      FROM public.campaign_recipients
      WHERE campaign_id = NEW.campaign_id
    ) counts
    WHERE c.id = NEW.campaign_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.campaign_steps_update_counts()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.status IS DISTINCT FROM NEW.status
     AND NEW.step_id IS NOT NULL
  THEN
    UPDATE public.campaign_steps cs
    SET
      total_sent   = counts.total_sent,
      total_failed = counts.total_failed
    FROM (
      SELECT
        COUNT(*) FILTER (WHERE status IN ('enviado', 'abriu', 'clicou')) AS total_sent,
        COUNT(*) FILTER (WHERE status = 'falhou') AS total_failed
      FROM public.campaign_recipients
      WHERE step_id = NEW.step_id
    ) counts
    WHERE cs.id = NEW.step_id;
  END IF;
  RETURN NEW;
END;
$$;
