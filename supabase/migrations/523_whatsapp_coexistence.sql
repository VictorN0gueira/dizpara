-- Migration 523: Bloco D (Coexistência) da API oficial do WhatsApp. Ver
-- docs/superpowers/plans/2026-09-21-whatsapp-oficial-bloco-d-coexistencia.md.
--
-- 1. Duas colunas novas em whatsapp_instances pra marcar o modo de operação
--    da conexão Meta: is_on_biz_app (tri-state: true=coexistência confirmada,
--    false=Cloud-API-puro confirmado, null=ainda não determinado -- o mesmo
--    tri-state que o macro plano descreve pro fluxo de registro condicional)
--    e platform_type (espelha o campo que a própria Meta devolve em
--    GET /{phone_number_id}?fields=is_on_biz_app,platform_type). A coluna
--    `provider`/demais campos meta_* já existem desde a migration
--    515_whatsapp_instances_meta_official_provider.sql -- aqui só
--    acrescentamos as 2 novas.
--
-- 2. Tabela whatsapp_history_sync_log: rastreia o progresso dos 2 disparos
--    de sincronização inicial (smb_app_state_sync = contatos, history =
--    histórico de mensagem em 3 fases) que só podem ser feitos UMA VEZ cada
--    dentro de 24h após o onboarding de coexistência. Sem isso não dá pra
--    saber se um disparo já foi feito (evitar duplicar) nem mostrar
--    progresso na UI. Mesmo padrão de RLS (leitura por org ou platform
--    admin, escrita só por service_role) de whatsapp_official_usage_log
--    (migration 516_whatsapp_official_tables.sql).
--
-- 3. Tabela whatsapp_synced_contacts: tracking informativo dos contatos que
--    a Meta sincroniza via smb_app_state_sync -- NÃO cria lead nenhum (o
--    DizPara é CRM de prospecção, não inbox, decisão já tomada no macro
--    plano). Serve só pra idempotência (não reprocessar o mesmo contato) e
--    pra eventualmente marcar num lead já existente que o contato saiu da
--    agenda do celular, sem apagar nada (removed_at, nunca DELETE).
--
-- Nota de REVOKE: nomeando PUBLIC, anon E authenticated explicitamente --
-- ALTER DEFAULT PRIVILEGES neste banco concede EXECUTE/grants direto pra
-- anon/authenticated (não só via o pseudo-role PUBLIC), então um REVOKE que
-- não nomeie as 3 roles é um no-op silencioso (armadilha já documentada no
-- CLAUDE.md deste projeto, achada em várias rodadas de auditoria).

ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS is_on_biz_app boolean,
  ADD COLUMN IF NOT EXISTS platform_type text;

COMMENT ON COLUMN public.whatsapp_instances.is_on_biz_app IS
  'Tri-state (Bloco D): true=coexistência confirmada com a Meta (NUNCA chamar /register nesse número), false=Cloud API pura confirmada, null=ainda não determinado.';
COMMENT ON COLUMN public.whatsapp_instances.platform_type IS
  'Espelha o campo platform_type devolvido por GET /{phone_number_id}?fields=is_on_biz_app,platform_type -- informativo (ex. "SMB_APP", "CLOUD_API").';

CREATE TABLE public.whatsapp_history_sync_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  sync_type text NOT NULL CHECK (sync_type IN ('smb_app_state_sync', 'history')),
  phase smallint NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'failed')),
  progress smallint NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  chunk_order integer,
  error_message text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (instance_id, sync_type, phase)
);

CREATE INDEX idx_whatsapp_history_sync_log_instance ON public.whatsapp_history_sync_log (instance_id);
CREATE INDEX idx_whatsapp_history_sync_log_org ON public.whatsapp_history_sync_log (org_id, requested_at DESC);

ALTER TABLE public.whatsapp_history_sync_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "whatsapp_history_sync_log_read_org_or_admin" ON public.whatsapp_history_sync_log
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id() OR public.is_platform_admin());
REVOKE ALL ON public.whatsapp_history_sync_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.whatsapp_history_sync_log TO authenticated;
GRANT INSERT, UPDATE ON public.whatsapp_history_sync_log TO service_role;

CREATE TABLE public.whatsapp_synced_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  phone text NOT NULL,
  matched_lead_id uuid REFERENCES public.leads(id) ON DELETE SET NULL,
  removed_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (instance_id, phone)
);

CREATE INDEX idx_whatsapp_synced_contacts_instance ON public.whatsapp_synced_contacts (instance_id);
-- Toda FK deveria ter índice -- sem isso, o ON DELETE SET NULL de
-- matched_lead_id faz seq scan na tabela inteira toda vez que um lead é
-- excluído (mesma lição já registrada em idx_whatsapp_official_usage_log_instance,
-- migration 516).
CREATE INDEX idx_whatsapp_synced_contacts_matched_lead ON public.whatsapp_synced_contacts (matched_lead_id);

ALTER TABLE public.whatsapp_synced_contacts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "whatsapp_synced_contacts_read_org_or_admin" ON public.whatsapp_synced_contacts
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id() OR public.is_platform_admin());
REVOKE ALL ON public.whatsapp_synced_contacts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.whatsapp_synced_contacts TO authenticated;
GRANT INSERT, UPDATE ON public.whatsapp_synced_contacts TO service_role;
