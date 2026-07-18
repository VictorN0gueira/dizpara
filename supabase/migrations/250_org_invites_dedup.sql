-- Migration 250: impede convite duplicado pendente pro mesmo e-mail na mesma org
CREATE UNIQUE INDEX IF NOT EXISTS org_invites_org_email_pending_uidx
  ON public.org_invites (org_id, lower(email))
  WHERE accepted_at IS NULL;
