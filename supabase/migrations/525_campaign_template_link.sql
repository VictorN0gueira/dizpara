-- 525_campaign_template_link.sql
--
-- Fase 2 do WhatsApp Oficial, Bloco 2: vincula campanha (e cada passo de
-- sequência) a um template aprovado do canal oficial, e permite rastrear
-- o custo real de whatsapp_official_usage_log por campanha.
--
-- ON DELETE SET NULL (não RESTRICT nem CASCADE): apagar um template não
-- deveria travar nem apagar em cascata uma campanha que já foi enviada
-- usando ele -- só desvincula o histórico. Mesmo raciocínio de
-- campaigns.whatsapp_instance_id, que já usa SET NULL hoje (achado real
-- de revisão: campaign_steps.whatsapp_instance_id, ao contrário, NÃO tem
-- ON DELETE nenhum -- NO ACTION padrão -- desde a migration 121 original;
-- não confundir as duas ao usar como precedente).

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS whatsapp_template_id uuid REFERENCES public.whatsapp_templates(id) ON DELETE SET NULL;

ALTER TABLE public.campaign_steps
  ADD COLUMN IF NOT EXISTS whatsapp_template_id uuid REFERENCES public.whatsapp_templates(id) ON DELETE SET NULL;

ALTER TABLE public.whatsapp_official_usage_log
  ADD COLUMN IF NOT EXISTS campaign_id uuid REFERENCES public.campaigns(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_whatsapp_official_usage_log_campaign_id
  ON public.whatsapp_official_usage_log (campaign_id)
  WHERE campaign_id IS NOT NULL;

COMMENT ON COLUMN public.campaigns.whatsapp_template_id IS
  'Template aprovado do canal oficial usado por esta campanha (Fase 2, Bloco 2). NULL = texto livre (sujeito a janela de 24h) ou canal não-oficial.';
COMMENT ON COLUMN public.whatsapp_official_usage_log.campaign_id IS
  'Preenchido via lookup em campaign_recipients.wa_message_id no momento do metering (meta-whatsapp-webhook/index.ts, handleStatuses) -- NULL quando o envio não veio de uma campanha (automação avulsa).';
