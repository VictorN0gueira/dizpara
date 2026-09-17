-- Migration 506 — tabela de log granular de envios TRANSACIONAIS (e-mail e
-- WhatsApp automatizado), pra fechar o ponto cego documentado na spec
-- docs/superpowers/specs/2026-09-17-observabilidade-envios-transacionais-design.md:
-- admin_email_health() (migration 432) só mede e-mail de CAMPANHA
-- (campaign_recipients), nunca e-mail transacional (boas-vindas, fatura,
-- convite, avisos de carência, etc) -- hoje esses envios são "atire e
-- esqueça", sem log de sucesso em lugar nenhum. WhatsApp automatizado
-- (Gatilhos/Fluxos) só loga falha (platform_error_log), nunca sucesso.
--
-- Mesmo padrão de "log granular por chamada, público só-superadmin" já
-- provado em ai_usage_log (migration 464) e places_api_usage_log (migration
-- 433): RLS com única policy de SELECT gateada por is_platform_admin(),
-- escrita por insert direto do Edge Function via cliente service_role (não
-- RPC de escrita), publicado no supabase_realtime pro painel atualizar ao
-- vivo.
--
-- recipient é texto livre (endereço de e-mail ou telefone), não FK -- mesmo
-- espírito de org_activity_log.entity_name (rótulo descritivo, não
-- normalizado). Nem todo envio tem um profiles.id limpo pra referenciar (ex.
-- WhatsApp automatizado vai pro leads.phone, não pra um usuário do sistema),
-- e essa PII já é visível ao superadmin em outras telas do próprio painel
-- (ex. AdminOrgDetail) -- não é uma superfície de exposição nova.
--
-- send_type é texto livre, não enum fechado -- já são 19 tipos de e-mail em
-- _shared/transactional-templates.ts (mais 'team_invite', que não usa o
-- helper de template) e crescem; um CHECK IN (...) exigiria migration toda
-- vez que um template novo aparecer, sem ganho de segurança real (a coluna é
-- só descritiva). Valores esperados hoje: os 19 nomes de template + 'team_invite'
-- pro canal 'email'; 'trigger_action'/'flow_action' pro canal 'whatsapp'.
CREATE TABLE public.transactional_send_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  send_type text NOT NULL,
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  recipient text,
  status text NOT NULL CHECK (status IN ('sent', 'failed')),
  error_message text,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_transactional_send_log_created ON public.transactional_send_log (created_at DESC);
CREATE INDEX idx_transactional_send_log_channel ON public.transactional_send_log (channel, created_at DESC);
CREATE INDEX idx_transactional_send_log_org ON public.transactional_send_log (org_id, created_at DESC);

ALTER TABLE public.transactional_send_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "platform_admins_read_transactional_send_log" ON public.transactional_send_log
  FOR SELECT USING (is_platform_admin());

REVOKE ALL ON public.transactional_send_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.transactional_send_log TO authenticated;
GRANT INSERT ON public.transactional_send_log TO service_role;

ALTER PUBLICATION supabase_realtime ADD TABLE public.transactional_send_log;
