-- Migration 516 — 3 tabelas novas da Fase 0 (WhatsApp API Oficial). Ver
-- docs/superpowers/specs/2026-09-17-whatsapp-api-oficial-design.md.
--
-- Estúdio de templates -- o corpo funcional (submissão pra Meta, mapeamento
-- de variável) é construído na Fase 4; aqui só o schema, seguindo o mesmo
-- padrão de RLS de whatsapp_instances (org lê os próprios, só owner/admin
-- escreve) confirmado em 145_whatsapp_instances_messages_campaign_steps_admin_write.sql:30-61.
CREATE TABLE public.whatsapp_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- RESTRICT, não CASCADE -- mesmo padrão de instance_id em tabelas de
  -- campanha (199_multi_instance_campaigns.sql:10,27, campaign_recipients/
  -- campaign_instance_configs), com manage-whatsapp-instance/index.ts:161-186
  -- traduzindo o erro 23503 do FK numa resposta 409 acionável ("desconecte
  -- em vez de excluir, ou remova as campanhas relacionadas primeiro") em
  -- vez de deixar apagar em cascata. Templates aprovados pela Meta levam
  -- dias pra reaprovação -- merecem a mesma proteção contra exclusão
  -- acidental da instância (inclusive limpeza automática de instância
  -- "fantasma", que ainda não filtra por provider).
  instance_id uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE RESTRICT,
  meta_template_id text,
  name text NOT NULL,
  language text NOT NULL DEFAULT 'pt_BR',
  category text NOT NULL CHECK (category IN ('MARKETING', 'UTILITY', 'AUTHENTICATION')),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending', 'approved', 'rejected', 'paused', 'disabled')),
  rejection_reason text,
  components jsonb NOT NULL DEFAULT '[]'::jsonb,
  variable_map jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  synced_at timestamptz
);
CREATE INDEX idx_whatsapp_templates_org ON public.whatsapp_templates (org_id);
CREATE INDEX idx_whatsapp_templates_instance ON public.whatsapp_templates (instance_id);

-- A Meta não permite dois templates com o mesmo nome+idioma na mesma WABA
-- -- refletimos essa regra aqui (tabela ainda vazia, sem risco de colisão
-- com dado existente). meta_template_id só é único quando preenchido
-- (nasce NULL em 'draft', até ser submetido e a Meta atribuir o ID real).
CREATE UNIQUE INDEX idx_whatsapp_templates_instance_name_lang
  ON public.whatsapp_templates (instance_id, name, language);
CREATE UNIQUE INDEX idx_whatsapp_templates_meta_template_id
  ON public.whatsapp_templates (meta_template_id)
  WHERE meta_template_id IS NOT NULL;

ALTER TABLE public.whatsapp_templates ENABLE ROW LEVEL SECURITY;

CREATE POLICY "whatsapp_templates_read_org" ON public.whatsapp_templates
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id());

-- INSERT/UPDATE: além de org_id = my_org_id() (não dá pra criar/mover o
-- registro pra outra org), exigimos que instance_id também pertença à
-- MESMA org. Sem esse EXISTS, um admin da própria org poderia informar o
-- instance_id de OUTRA org no payload -- exatamente o gap que a migration
-- 201 (201_security_hardening_multi_instance.sql:123-151) já achou e
-- corrigiu em campaign_instance_configs ("o WITH CHECK anterior só
-- verificava que campaign_id pertencia à org... um atacante poderia
-- enviar um instance_id de outra org no INSERT"). Mesma classe de bug,
-- corrigida aqui desde a criação da tabela em vez de precisar de uma
-- migration de fix depois.
CREATE POLICY "whatsapp_templates_insert_admin" ON public.whatsapp_templates
  FOR INSERT TO authenticated
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
    AND EXISTS (
      SELECT 1 FROM public.whatsapp_instances wi
      WHERE wi.id = whatsapp_templates.instance_id
        AND wi.org_id = public.my_org_id()
    )
  );

CREATE POLICY "whatsapp_templates_update_admin" ON public.whatsapp_templates
  FOR UPDATE TO authenticated
  USING (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'))
  WITH CHECK (
    org_id = public.my_org_id()
    AND public.my_org_role() IN ('owner', 'admin')
    AND EXISTS (
      SELECT 1 FROM public.whatsapp_instances wi
      WHERE wi.id = whatsapp_templates.instance_id
        AND wi.org_id = public.my_org_id()
    )
  );

CREATE POLICY "whatsapp_templates_delete_admin" ON public.whatsapp_templates
  FOR DELETE TO authenticated
  USING (org_id = public.my_org_id() AND public.my_org_role() IN ('owner', 'admin'));

REVOKE ALL ON public.whatsapp_templates FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_templates TO authenticated;
GRANT ALL ON public.whatsapp_templates TO service_role;

-- Metering de custo real da API oficial -- espelha ai_usage_log (migration
-- 464), MAS com uma diferença deliberada: ai_usage_log é ferramenta
-- interna só-admin; aqui a própria org precisa ver quanto está gastando
-- (decisão de produto da Fase 5, "cliente ciente de quanto vai pagar"),
-- então a policy de leitura inclui a própria org, não só is_platform_admin().
CREATE TABLE public.whatsapp_official_usage_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  instance_id uuid REFERENCES public.whatsapp_instances(id) ON DELETE SET NULL,
  conversation_id text,
  category text NOT NULL CHECK (category IN ('MARKETING', 'UTILITY', 'AUTHENTICATION', 'SERVICE')),
  country text,
  cost_usd numeric(14, 8) NOT NULL DEFAULT 0,
  billable boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_whatsapp_official_usage_log_created ON public.whatsapp_official_usage_log (created_at DESC);
CREATE INDEX idx_whatsapp_official_usage_log_org ON public.whatsapp_official_usage_log (org_id, created_at DESC);
-- Toda FK deveria ter índice -- sem isso, o ON DELETE SET NULL acima faz
-- seq scan na tabela inteira toda vez que uma instância é excluída.
CREATE INDEX idx_whatsapp_official_usage_log_instance ON public.whatsapp_official_usage_log (instance_id);

-- Dedup de reentrega de webhook: a Meta documenta entrega "at least once"
-- -- sem essa constraint, o mesmo evento faturável pode ser gravado 2x,
-- dobrando o custo mostrado à org (o que esta tabela existe justamente
-- pra evitar). Mesma classe de bug que o CLAUDE.md já documenta pro
-- trigger-processor ("lote agendado duplicava envio" por lease expirado).
-- Parcial (WHERE conversation_id IS NOT NULL) porque nem toda linha tem
-- conversation_id (ex. linha de teste/backfill manual).
CREATE UNIQUE INDEX idx_whatsapp_official_usage_log_dedup
  ON public.whatsapp_official_usage_log (conversation_id, category)
  WHERE conversation_id IS NOT NULL;

ALTER TABLE public.whatsapp_official_usage_log ENABLE ROW LEVEL SECURITY;

-- Só SELECT é liberado (pra org dona OU platform admin) -- não há policy
-- de INSERT/UPDATE/DELETE pra authenticated, então nenhuma coluna desta
-- tabela (org_id, cost_usd, billable, etc.) pode ser escrita ou
-- adulterada por usuário comum via REST; só o service_role grava (Edge
-- Function que fala com a Graph API é quem sabe o custo real).
CREATE POLICY "whatsapp_official_usage_log_read_org_or_admin" ON public.whatsapp_official_usage_log
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id() OR public.is_platform_admin());

REVOKE ALL ON public.whatsapp_official_usage_log FROM anon;
GRANT SELECT ON public.whatsapp_official_usage_log TO authenticated;
GRANT INSERT ON public.whatsapp_official_usage_log TO service_role;

-- Tabela de preço por categoria de conversa/país, importada à mão -- a
-- Meta não expõe API de cotação em tempo real. Só-admin (configuração
-- global da plataforma, não por-org) -- sem policy de escrita pra
-- authenticated, só service_role grava/atualiza os preços.
CREATE TABLE public.whatsapp_conversation_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country text NOT NULL,
  category text NOT NULL CHECK (category IN ('MARKETING', 'UTILITY', 'AUTHENTICATION', 'SERVICE')),
  price_usd numeric(10, 6) NOT NULL,
  effective_from date NOT NULL DEFAULT CURRENT_DATE,
  -- Origem/autoria do preço (ex. "importado manualmente 2026-09-18" ou
  -- nome de quem importou) -- não é FK pra usuário, só rastro em texto
  -- pra investigar se um preço foi digitado errado.
  source text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (country, category, effective_from)
);

ALTER TABLE public.whatsapp_conversation_prices ENABLE ROW LEVEL SECURITY;

-- Leitura liberada pra todo authenticated (não filtrado por org) porque é
-- tabela de preço público da Meta, igual pra todo mundo -- não é dado de
-- nenhuma org específica.
CREATE POLICY "whatsapp_conversation_prices_read_authenticated" ON public.whatsapp_conversation_prices
  FOR SELECT TO authenticated
  USING (true);

REVOKE ALL ON public.whatsapp_conversation_prices FROM anon;
GRANT SELECT ON public.whatsapp_conversation_prices TO authenticated;
GRANT ALL ON public.whatsapp_conversation_prices TO service_role;
