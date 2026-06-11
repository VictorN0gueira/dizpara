-- Migration 176: validação de número WhatsApp nos leads
-- Permite cachear se um número existe no WhatsApp (via Evolution API)
-- para evitar envios para números inválidos que aumentam o risco de ban.
-- Colunas nullable — sem breaking change para código existente.

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS whatsapp_valid boolean,
  ADD COLUMN IF NOT EXISTS whatsapp_validated_at timestamptz;

-- Índice para queries que filtram por status de validação
CREATE INDEX IF NOT EXISTS idx_leads_whatsapp_validation
  ON public.leads (org_id, whatsapp_valid, whatsapp_validated_at)
  WHERE whatsapp_valid IS NOT NULL;

COMMENT ON COLUMN public.leads.whatsapp_valid IS
  'NULL = não verificado; TRUE = número existe no WhatsApp; FALSE = número inválido';
COMMENT ON COLUMN public.leads.whatsapp_validated_at IS
  'Timestamp da última verificação via Evolution API. Cache válido por 30 dias.';
