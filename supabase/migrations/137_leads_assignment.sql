-- Migration 137: Atribuição de leads — assigned_to + created_by em leads

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS assigned_to uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS created_by  uuid REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Índices para performance: queries filtrando leads por responsável
CREATE INDEX IF NOT EXISTS idx_leads_assigned_to ON public.leads(assigned_to) WHERE assigned_to IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_leads_created_by  ON public.leads(created_by)  WHERE created_by  IS NOT NULL;
-- Índice composto para RLS de member (assigned_to=uid OU created_by=uid, org_id para partition)
CREATE INDEX IF NOT EXISTS idx_leads_org_member  ON public.leads(org_id, assigned_to, created_by);
