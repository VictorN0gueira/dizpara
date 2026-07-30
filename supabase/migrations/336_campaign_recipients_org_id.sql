-- Fase 9 da auditoria completa (2026-07-30, continuação): campaign_recipients
-- nunca teve coluna org_id — o listener Realtime de CalendarPage.tsx não
-- conseguia filtrar por org, então recebia (via WebSocket) eventos de INSERT
-- de recipient de grupo (recipient_type='wa_group') de QUALQUER org da
-- plataforma, não só a própria. Vazamento estreito (só um campaign_id em
-- UUID, sem PII), mas ainda um gap de isolamento real.
--
-- Aditivo e retrocompatível: coluna nullable + trigger BEFORE INSERT que
-- deriva org_id de campaigns.org_id via campaign_id (COALESCE preserva um
-- valor explícito, se algum dia algum INSERT passar a informar). Nenhum dos
-- 6+ pontos de INSERT em campaign_recipients (Edge Functions) precisa mudar.

ALTER TABLE public.campaign_recipients
  ADD COLUMN IF NOT EXISTS org_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE;

-- Backfill (confirmado: 0 linhas em produção no momento desta migration —
-- instantâneo; mantido por correção mesmo que a tabela cresça antes do deploy)
UPDATE public.campaign_recipients cr
SET org_id = c.org_id
FROM public.campaigns c
WHERE cr.campaign_id = c.id AND cr.org_id IS NULL;

CREATE OR REPLACE FUNCTION public.set_campaign_recipient_org_id()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.org_id IS NULL THEN
    SELECT org_id INTO NEW.org_id FROM public.campaigns WHERE id = NEW.campaign_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_set_campaign_recipient_org_id ON public.campaign_recipients;
CREATE TRIGGER trg_set_campaign_recipient_org_id
  BEFORE INSERT ON public.campaign_recipients
  FOR EACH ROW EXECUTE FUNCTION public.set_campaign_recipient_org_id();

CREATE INDEX IF NOT EXISTS campaign_recipients_org_id_idx
  ON public.campaign_recipients(org_id);
