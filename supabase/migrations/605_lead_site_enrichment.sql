-- 605 — Enriquecimento de leads pelo site do próprio lead (Fase 1: banco).
-- Aplicar com: psql -v ON_ERROR_STOP=1 (o runbook usa `cat | psql`, que SEGUE depois de um erro). NÃO colocar BEGIN/COMMIT aqui.
--
-- O worker (Edge Function `enrich-lead-website`) lê a home do site do lead (e, se faltar e-mail, até 2 páginas de contato),
-- respeitando robots.txt, e grava e-mail + Instagram/Facebook/LinkedIn (empresa)/WhatsApp. TODO o acesso a estas tabelas e funções é
-- do service_role: o usuário logado nunca chama nada daqui (a RPC de "Enriquecer agora" para a tela é a Fase 3, migration 606).
--
-- Desenho (cada ponto vem de uma armadilha já paga neste projeto — CLAUDE.md):
--  * fila no molde da 460/461 (FOR UPDATE SKIP LOCKED + reaproveita 'processing' preso); o claim usa CTE MATERIALIZED, porque
--    `UPDATE … WHERE id IN (SELECT … LIMIT n FOR UPDATE SKIP LOCKED)` pode reivindicar mais de n linhas (visto ao vivo na 577);
--  * cota mensal por contador atômico (molde 560/562, mês de Brasília), cobrada na ENTRADA da fila e ESTORNADA se o lead não rendeu
--    leitura (pulado/falhou) — um trabalho que o site recusou não gasta a cota do cliente;
--  * `plan_resource_limit` reescrito colando o CASE VIVO inteiro (pg_get_functiondef de 2026-10-08) + 1 ramo novo;
--  * `erase_lead_data` reescrito colando a definição VIVA inteira (inclui a 586 e a 603) + as colunas novas e a fila;
--  * a fila NÃO guarda o site: o claim lê `leads.website` na hora, então apagar o lead (LGPD) já corta o dado;
--  * `settle_lead_enrichment` aplica o resultado, move a fila e grava o log NA MESMA transação (nada fica pela metade) e nunca
--    levanta exceção por dado ruim do site — uma exceção deixaria a linha em 'processing' e o claim a reaproveitaria em laço.

SET lock_timeout = '3s';

-- ── 1) colunas novas em leads ────────────────────────────────────────────────────────────────────────────────────────────────────
-- URLs em forma CANÔNICA (host fixo + handle saneado): a tela as renderiza como link, então o banco recusa qualquer outra coisa
-- (javascript:, outro domínio, caminho solto) — vale para QUALQUER escritor (worker, API, importação, PostgREST direto).
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS instagram_url        text,
  ADD COLUMN IF NOT EXISTS facebook_url         text,
  ADD COLUMN IF NOT EXISTS linkedin_url         text,
  ADD COLUMN IF NOT EXISTS whatsapp_link        text,
  ADD COLUMN IF NOT EXISTS site_enriched_at     timestamptz,
  ADD COLUMN IF NOT EXISTS site_enriched_result text;

-- Fonte única do formato: o CHECK e o apply do worker usam esta função (não há como um divergir do outro).
-- IMMUTABLE e sem SECURITY DEFINER de propósito: o CHECK roda como o usuário que escreve e precisa do EXECUTE padrão.
CREATE OR REPLACE FUNCTION public.lead_social_url_ok(p_kind text, p_value text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
AS $$
  SELECT CASE p_kind
    WHEN 'instagram' THEN p_value ~ '^https://www\.instagram\.com/[A-Za-z0-9_.]{1,30}/$'
                      AND p_value ~ '^https://www\.instagram\.com/[._]*[A-Za-z0-9]'
    WHEN 'facebook'  THEN p_value ~ '^https://www\.facebook\.com/[A-Za-z0-9_.-]{3,80}$'
                      AND p_value ~ '^https://www\.facebook\.com/[._-]*[A-Za-z0-9]'
    WHEN 'linkedin'  THEN p_value ~ '^https://www\.linkedin\.com/company/[A-Za-z0-9_.-]{1,100}/$'
                      AND p_value ~ '^https://www\.linkedin\.com/company/[._-]*[A-Za-z0-9]'
    WHEN 'whatsapp'  THEN p_value ~ '^https://wa\.me/[0-9]{10,15}$'
    ELSE false
  END;
$$;

COMMENT ON FUNCTION public.lead_social_url_ok(text, text) IS
  'Formato canônico das URLs sociais gravadas em leads (instagram|facebook|linkedin|whatsapp). Usada pelos CHECKs e pelo apply do worker.';

-- Índices da checagem de contato repetido na organização (`_apply_lead_site_contacts`): sem eles cada settle varreria os leads da org
-- 5 vezes, com a fila e o lead travados. Parciais: nascem vazios (custo zero hoje) e só crescem com o que o enriquecimento grava.
CREATE INDEX IF NOT EXISTS leads_org_instagram_url_idx ON public.leads (org_id, instagram_url) WHERE instagram_url IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_org_facebook_url_idx  ON public.leads (org_id, facebook_url)  WHERE facebook_url  IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_org_linkedin_url_idx  ON public.leads (org_id, linkedin_url)  WHERE linkedin_url  IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_org_whatsapp_link_idx ON public.leads (org_id, whatsapp_link) WHERE whatsapp_link IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_org_email_lower_idx   ON public.leads (org_id, lower(email))  WHERE email IS NOT NULL;

-- NOT VALID + VALIDATE: as colunas acabaram de nascer (todas NULL); o VALIDATE faz uma varredura de `leads`, mas só segura SHARE UPDATE EXCLUSIVE
-- (não bloqueia escrita), então não há janela de bloqueio.
-- DROP IF EXISTS no mesmo ALTER: reaplicar o arquivo (depois de uma falha no meio, `psql -v ON_ERROR_STOP=1`) não para aqui.
ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_instagram_url_canonical,
  DROP CONSTRAINT IF EXISTS leads_facebook_url_canonical,
  DROP CONSTRAINT IF EXISTS leads_linkedin_url_canonical,
  DROP CONSTRAINT IF EXISTS leads_whatsapp_link_canonical,
  DROP CONSTRAINT IF EXISTS leads_site_enriched_result_chk,
  ADD CONSTRAINT leads_instagram_url_canonical CHECK (instagram_url IS NULL OR public.lead_social_url_ok('instagram', instagram_url)) NOT VALID,
  ADD CONSTRAINT leads_facebook_url_canonical  CHECK (facebook_url  IS NULL OR public.lead_social_url_ok('facebook',  facebook_url))  NOT VALID,
  ADD CONSTRAINT leads_linkedin_url_canonical  CHECK (linkedin_url  IS NULL OR public.lead_social_url_ok('linkedin',  linkedin_url))  NOT VALID,
  ADD CONSTRAINT leads_whatsapp_link_canonical CHECK (whatsapp_link IS NULL OR public.lead_social_url_ok('whatsapp',  whatsapp_link)) NOT VALID,
  ADD CONSTRAINT leads_site_enriched_result_chk CHECK (site_enriched_result IS NULL OR site_enriched_result IN ('found', 'empty', 'skipped', 'failed')) NOT VALID;

ALTER TABLE public.leads VALIDATE CONSTRAINT leads_instagram_url_canonical;
ALTER TABLE public.leads VALIDATE CONSTRAINT leads_facebook_url_canonical;
ALTER TABLE public.leads VALIDATE CONSTRAINT leads_linkedin_url_canonical;
ALTER TABLE public.leads VALIDATE CONSTRAINT leads_whatsapp_link_canonical;
ALTER TABLE public.leads VALIDATE CONSTRAINT leads_site_enriched_result_chk;

COMMENT ON COLUMN public.leads.site_enriched_at IS
  'Última tentativa de leitura do site do lead (qualquer desfecho final). Barra reenfileirar o mesmo lead por 30 dias.';
COMMENT ON COLUMN public.leads.site_enriched_result IS
  'found = o site trouxe algum contato | empty = site lido, nada encontrado | skipped = não dá para ler (robots, DNS, rede social…) | failed = tentativas esgotadas.';

-- ── 2) contador mensal da cota (molde 560/562) ──────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.lead_enrichment_usage_monthly (
  org_id      uuid    NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  month_start date    NOT NULL,
  count       integer NOT NULL DEFAULT 0 CHECK (count >= 0),
  PRIMARY KEY (org_id, month_start)
);

-- ── 3) fila de trabalho ─────────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.lead_enrichment_queue (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- SEM FK para leads, de propósito. Ao excluir o lead a linha SOBREVIVE e o worker a fecha pelo caminho normal: o claim faz LEFT JOIN
  -- e devolve website NULL, o settle encerra como skipped e ESTORNA a vaga. Com ON DELETE CASCADE a vaga cobrada sumia junto com a
  -- linha (exclusão em massa de leads pendentes = centenas de vagas perdidas até o fim do mês). Com SET NULL havia um ciclo de locks:
  -- o DELETE em lote trava os leads e, no fim do comando, a ação da FK precisa da linha da fila, que o settle já travou e que espera
  -- o lead (deadlock de 1 s derrubando o lote do usuário) — e o INSERT do enqueue falhava com 23503 se o lead sumisse no meio.
  lead_id         uuid,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'skipped', 'failed')),
  priority        integer NOT NULL DEFAULT 0,
  attempts        integer NOT NULL DEFAULT 0,
  max_attempts    integer NOT NULL DEFAULT 3,
  next_attempt_at timestamptz,
  quota_month     date NOT NULL,
  result_reason   text CHECK (result_reason IS NULL OR result_reason ~ '^[a-z0-9_]{1,60}$'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  claimed_at      timestamptz,
  completed_at    timestamptz
);

-- um lead tem no máximo UMA linha ativa; reenfileirar um lead que já está na fila não cobra a cota duas vezes
CREATE UNIQUE INDEX IF NOT EXISTS lead_enrichment_queue_one_active_per_lead
  ON public.lead_enrichment_queue (lead_id) WHERE status IN ('pending', 'processing');
CREATE INDEX IF NOT EXISTS lead_enrichment_queue_claim_idx
  ON public.lead_enrichment_queue (priority DESC, created_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS lead_enrichment_queue_done_idx
  ON public.lead_enrichment_queue (completed_at) WHERE status IN ('done', 'skipped', 'failed');
-- reaproveitamento de 'processing' preso (claim e heartbeat): sem este índice o filtro `status='processing' AND claimed_at < …` varre a fila toda
CREATE INDEX IF NOT EXISTS lead_enrichment_queue_stale_idx
  ON public.lead_enrichment_queue (claimed_at) WHERE status = 'processing';
CREATE INDEX IF NOT EXISTS lead_enrichment_queue_lead_idx ON public.lead_enrichment_queue (lead_id);
CREATE INDEX IF NOT EXISTS lead_enrichment_queue_org_idx ON public.lead_enrichment_queue (org_id);

-- ── 4) log de uso (sem dado pessoal: só ids e contagens) ───────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.lead_enrichment_usage_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id        uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  lead_id       uuid,
  outcome       text NOT NULL CHECK (outcome IN ('done', 'skipped', 'retry', 'failed')),
  reason        text CHECK (reason IS NULL OR reason ~ '^[a-z0-9_]{1,60}$'),
  pages         integer,
  bytes         integer,
  duration_ms   integer,
  email_found   boolean NOT NULL DEFAULT false,
  socials_found smallint NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lead_enrichment_usage_log_created_idx ON public.lead_enrichment_usage_log (created_at);
-- a FK org_id é SET NULL: excluir uma organização varre esta coluna (sem índice seria uma varredura do log inteiro)
CREATE INDEX IF NOT EXISTS lead_enrichment_usage_log_org_idx ON public.lead_enrichment_usage_log (org_id);

-- Só service_role. O default privileges do schema public dá ALL a anon/authenticated em tabela nova: nomear as TRÊS roles (CLAUDE.md).
-- RLS ligada e SEM política: nem o PostgREST de um usuário logado alcança estas tabelas.
ALTER TABLE public.lead_enrichment_usage_monthly ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_enrichment_queue         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_enrichment_usage_log     ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lead_enrichment_usage_monthly FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.lead_enrichment_queue         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.lead_enrichment_usage_log     FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.lead_enrichment_usage_monthly TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.lead_enrichment_queue         TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.lead_enrichment_usage_log     TO service_role;

COMMENT ON TABLE public.lead_enrichment_queue IS
  'Fila do enriquecimento pelo site do lead. Não guarda o site (o claim lê leads.website na hora). Só service_role.';
COMMENT ON TABLE public.lead_enrichment_usage_monthly IS
  'Contador mensal (mês de Brasília) da cota lead_enrichment_monthly. Cobra na entrada da fila, estorna se o lead não rendeu leitura.';
COMMENT ON TABLE public.lead_enrichment_usage_log IS
  'Uma linha por tentativa de leitura de site (sem dado pessoal). Retenção de 90 dias.';

-- ── 5) teto mensal por plano ────────────────────────────────────────────────────────────────────────────────────────────────────
-- ATENÇÃO (CLAUDE.md): CREATE OR REPLACE sem colar o CASE inteiro já apagou recursos de outros planos duas vezes (230, 417).
-- Abaixo está o CASE VIVO de 2026-10-08 (pg_get_functiondef) + o ramo lead_enrichment_monthly. Valores do ramo novo: o dobro do teto
-- mensal de leads de cada plano (200/450/1300/15000), para caber o reprocessamento da base antiga sem travar; fácil subir, chato descer.
CREATE OR REPLACE FUNCTION public.plan_resource_limit(p_plan text, p_resource text)
RETURNS integer
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN p_resource = 'email_configs' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 10
        ELSE 1
      END
    WHEN p_resource = 'whatsapp_instances' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5  -- era 3; sem sub-limite de tipo, qualquer combinação até 5+
        WHEN 'business' THEN 5
        ELSE 0
      END
    WHEN p_resource = 'flow_automations' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 5
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    WHEN p_resource = 'triggers' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 5
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    WHEN p_resource = 'radar_monitors' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 9999
        ELSE 1
      END
    WHEN p_resource = 'campaign_schedules' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1
      END
    -- Recursos novos (Fase 2, Bloco 1, 2026-09-21) --------------------------
    WHEN p_resource = 'whatsapp_templates' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 10
        WHEN 'pro'      THEN 30
        WHEN 'business' THEN 100
        ELSE 0
      END
    WHEN p_resource = 'official_automations' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 15
        ELSE 0
      END
    WHEN p_resource = 'pipeline_followup_rules' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 10
        ELSE 0
      END
    WHEN p_resource = 'pipeline_followup_volume_monthly' THEN
      CASE p_plan
        WHEN 'basico'   THEN 30
        WHEN 'inicial'  THEN 100
        WHEN 'pro'      THEN 500
        WHEN 'business' THEN 2000
        ELSE 0
      END
    WHEN p_resource = 'automation_send_volume_monthly' THEN
      CASE p_plan
        WHEN 'basico'   THEN 150
        WHEN 'inicial'  THEN 500
        WHEN 'pro'      THEN 3000
        WHEN 'business' THEN 10000
        ELSE 0
      END
    -- Recurso novo (migration 561): envios reais de Fluxos PLUS por mês, por org (WhatsApp + e-mail juntos, nós de ação de um
    -- fluxo). Mesmos números de automation_send_volume_monthly -- mesma categoria/filosofia (teto de segurança generoso,
    -- feature estabelecida).
    WHEN p_resource = 'flow_send_volume_monthly' THEN
      CASE p_plan
        WHEN 'basico'   THEN 150
        WHEN 'inicial'  THEN 500
        WHEN 'pro'      THEN 3000
        WHEN 'business' THEN 10000
        ELSE 0
      END
    -- NOVO 566: API pública. Existe em TODOS os planos; o que muda é a quantidade de credenciais (as cotas de
    -- leads/campanhas/etc. que a API consome continuam sendo as do plano).
    WHEN p_resource = 'api_tokens' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 20
        ELSE 0
      END
    WHEN p_resource = 'api_webhook_endpoints' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 3
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 0
      END
    -- NOVO 605: leituras de site de lead por mês, por org (cota do enriquecimento pelo site).
    WHEN p_resource = 'lead_enrichment_monthly' THEN
      CASE p_plan
        WHEN 'basico'   THEN 400
        WHEN 'inicial'  THEN 900
        WHEN 'pro'      THEN 2600
        WHEN 'business' THEN 30000
        ELSE 0
      END
    ELSE 0
  END;
$$;

-- ── 6) funções internas (só o dono as executa: chamadas por settle/enqueue, que são SECURITY DEFINER) ────────────────────────────
CREATE OR REPLACE FUNCTION public._log_lead_enrichment(
  p_org_id uuid, p_lead_id uuid, p_outcome text, p_reason text,
  p_pages integer, p_bytes integer, p_duration_ms integer, p_email_found boolean, p_socials_found integer
) RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.lead_enrichment_usage_log (org_id, lead_id, outcome, reason, pages, bytes, duration_ms, email_found, socials_found)
  VALUES (p_org_id, p_lead_id, p_outcome, p_reason, p_pages, p_bytes, p_duration_ms, COALESCE(p_email_found, false), COALESCE(p_socials_found, 0));
$$;

-- Grava o que o site trouxe. NUNCA sobrescreve dado que já existe (digitado, vindo do RDAP/CSV ou de leitura anterior). Dois UPDATEs
-- separados: o de e-mail toca email/email_source (dispara o webhook lead.updated e o recálculo de score), o das redes sociais não —
-- um único UPDATE com `email = CASE …` dispararia o evento mesmo sem mudança (o gatilho é `UPDATE OF <coluna>`, não "valor mudou").
CREATE OR REPLACE FUNCTION public._apply_lead_site_contacts(p_lead_id uuid, p_org_id uuid, p_contacts jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lead  public.leads%ROWTYPE;
  v_email text := lower(btrim(p_contacts ->> 'email'));
  v_ig    text := p_contacts ->> 'instagram';
  v_fb    text := p_contacts ->> 'facebook';
  v_li    text := p_contacts ->> 'linkedin';
  v_wa    text := p_contacts ->> 'whatsapp';
  v_set_email boolean;
  v_set_ig boolean;
  v_set_fb boolean;
  v_set_li boolean;
  v_set_wa boolean;
  v_found boolean;
  v_deduped boolean := false;
BEGIN
  SELECT * INTO v_lead FROM public.leads
  WHERE id = p_lead_id AND org_id = p_org_id AND lgpd_erased_at IS NULL
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('lead_gone', true);
  END IF;

  -- Quem pediu para parar (PARAR no WhatsApp ou no rodapé do e-mail), está em pausa ou foi descartado não ganha canal de contato novo.
  -- O enqueue já filtra, mas o estado pode ter mudado entre o enfileiramento e a leitura do site.
  IF v_lead.unsubscribed_email IS TRUE OR v_lead.unsubscribed_whatsapp IS TRUE OR v_lead.contact_pause_at IS NOT NULL
     OR v_lead.status = 'descartado' THEN
    RETURN jsonb_build_object('lead_gone', false, 'blocked', 'lead_opted_out');
  END IF;

  -- dado ruim vindo do site vira "não achou", nunca exceção (uma exceção prenderia a linha da fila em 'processing').
  -- Mesma regra do extrator: local-part começa por letra/dígito, sem '%'.
  IF v_email IS NULL OR length(v_email) > 254 OR v_email !~ '^[a-z0-9][a-z0-9._+-]{0,63}@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$' THEN v_email := NULL; END IF;
  IF NOT COALESCE(public.lead_social_url_ok('instagram', v_ig), false) THEN v_ig := NULL; END IF;
  IF NOT COALESCE(public.lead_social_url_ok('facebook',  v_fb), false) THEN v_fb := NULL; END IF;
  IF NOT COALESCE(public.lead_social_url_ok('linkedin',  v_li), false) THEN v_li := NULL; END IF;
  IF NOT COALESCE(public.lead_social_url_ok('whatsapp',  v_wa), false) THEN v_wa := NULL; END IF;

  -- Contato que JÁ está em outro lead da organização não é gravado de novo. É o sinal mais barato de contato de PLATAFORMA ou
  -- diretório (o mesmo SAC/Instagram em dezenas de leads cujo "site" é uma página de marketplace que a lista de plataformas não
  -- conhece) e evita que a mesma caixa receba a campanha duas vezes (franquias com o mesmo e-mail).
  IF v_email IS NOT NULL AND EXISTS (SELECT 1 FROM public.leads o WHERE o.org_id = p_org_id AND o.id <> p_lead_id AND lower(o.email) = v_email) THEN
    v_email := NULL; v_deduped := true;
  END IF;
  IF v_ig IS NOT NULL AND EXISTS (SELECT 1 FROM public.leads o WHERE o.org_id = p_org_id AND o.id <> p_lead_id AND o.instagram_url = v_ig) THEN v_ig := NULL; v_deduped := true; END IF;
  IF v_fb IS NOT NULL AND EXISTS (SELECT 1 FROM public.leads o WHERE o.org_id = p_org_id AND o.id <> p_lead_id AND o.facebook_url = v_fb) THEN v_fb := NULL; v_deduped := true; END IF;
  IF v_li IS NOT NULL AND EXISTS (SELECT 1 FROM public.leads o WHERE o.org_id = p_org_id AND o.id <> p_lead_id AND o.linkedin_url = v_li) THEN v_li := NULL; v_deduped := true; END IF;
  IF v_wa IS NOT NULL AND EXISTS (SELECT 1 FROM public.leads o WHERE o.org_id = p_org_id AND o.id <> p_lead_id AND o.whatsapp_link = v_wa) THEN v_wa := NULL; v_deduped := true; END IF;

  v_set_email := v_email IS NOT NULL AND (v_lead.email IS NULL OR btrim(v_lead.email) = '');
  v_set_ig    := v_ig IS NOT NULL AND v_lead.instagram_url IS NULL;
  v_set_fb    := v_fb IS NOT NULL AND v_lead.facebook_url IS NULL;
  v_set_li    := v_li IS NOT NULL AND v_lead.linkedin_url IS NULL;
  v_set_wa    := v_wa IS NOT NULL AND v_lead.whatsapp_link IS NULL;
  v_found     := v_email IS NOT NULL OR v_ig IS NOT NULL OR v_fb IS NOT NULL OR v_li IS NOT NULL OR v_wa IS NOT NULL;

  UPDATE public.leads SET
    instagram_url        = CASE WHEN v_set_ig THEN v_ig ELSE instagram_url END,
    facebook_url         = CASE WHEN v_set_fb THEN v_fb ELSE facebook_url END,
    linkedin_url         = CASE WHEN v_set_li THEN v_li ELSE linkedin_url END,
    whatsapp_link        = CASE WHEN v_set_wa THEN v_wa ELSE whatsapp_link END,
    site_enriched_at     = now(),
    site_enriched_result = CASE WHEN v_found THEN 'found' ELSE 'empty' END
  WHERE id = p_lead_id;

  IF v_set_email THEN
    UPDATE public.leads SET email = v_email, email_source = 'website' WHERE id = p_lead_id;
  END IF;

  RETURN jsonb_build_object(
    'lead_gone', false, 'blocked', NULL, 'deduped', v_deduped, 'found', v_found,
    'email', v_set_email, 'instagram', v_set_ig, 'facebook', v_set_fb, 'linkedin', v_set_li, 'whatsapp', v_set_wa
  );
END;
$$;

-- ── 7) enfileirar (service_role): valida pagamento, cota e elegibilidade; cobra a cota na entrada ─────────────────────────────────
-- p_force ignora a janela de 30 dias (o botão "Enriquecer agora" da Fase 3); a cota continua valendo. Declarado já aqui: acrescentar
-- um parâmetro depois criaria uma SOBRECARGA nova, nascida com EXECUTE aberto (CLAUDE.md, migration 564).
CREATE OR REPLACE FUNCTION public.enqueue_lead_enrichment(
  p_org_id uuid, p_lead_ids uuid[], p_priority integer DEFAULT 0, p_force boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_max_batch  CONSTANT integer := 500;
  c_window_days CONSTANT integer := 30;
  v_month    date := (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo'))::date;
  v_limit    integer;
  v_used     integer;
  v_enqueued integer := 0;
BEGIN
  IF p_org_id IS NULL OR p_lead_ids IS NULL OR cardinality(p_lead_ids) = 0 THEN
    RETURN jsonb_build_object('ok', true, 'enqueued', 0);
  END IF;
  IF cardinality(p_lead_ids) > c_max_batch THEN
    RETURN jsonb_build_object('ok', false, 'error', 'batch_too_large');
  END IF;
  IF public.check_subscription_active(p_org_id) IS DISTINCT FROM 'ok' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'payment_required');
  END IF;

  v_limit := public.get_org_resource_limit(p_org_id, 'lead_enrichment_monthly');

  -- Trava a linha do contador (org+mês) com FOR UPDATE: duas chamadas simultâneas (2 abas, retentativa) leem a mesma contagem se o
  -- lock for compartilhado (CLAUDE.md). A ordem de locks é contador -> fila; settle trava fila -> contador, mas só MODIFICA a linha
  -- da fila depois do contador, então o índice único da fila nunca espera por ele (sem ciclo).
  INSERT INTO public.lead_enrichment_usage_monthly (org_id, month_start, count) VALUES (p_org_id, v_month, 0) ON CONFLICT DO NOTHING;
  SELECT count INTO v_used FROM public.lead_enrichment_usage_monthly WHERE org_id = p_org_id AND month_start = v_month FOR UPDATE;

  IF v_used >= v_limit THEN
    RETURN jsonb_build_object('ok', true, 'enqueued', 0, 'quota_exhausted', true, 'quota_limit', v_limit, 'quota_used', v_used);
  END IF;

  WITH cand AS (
    SELECT l.id FROM public.leads l
    WHERE l.id = ANY (p_lead_ids)
      AND l.org_id = p_org_id
      AND l.lgpd_erased_at IS NULL
      AND l.website IS NOT NULL AND btrim(l.website) <> ''
      -- quem pediu para parar, está em pausa ou foi descartado não ganha canal novo nem gasta cota
      AND l.unsubscribed_email IS NOT TRUE AND l.unsubscribed_whatsapp IS NOT TRUE AND l.contact_pause_at IS NULL AND l.status <> 'descartado'
      AND (p_force OR l.site_enriched_at IS NULL OR l.site_enriched_at < now() - make_interval(days => c_window_days))
      -- o filtro de "já está na fila" vem ANTES do LIMIT: com 5 vagas e os 5 primeiros ids já enfileirados, o ON CONFLICT descartaria
      -- todos depois do corte e nenhum lead novo entraria
      AND NOT EXISTS (SELECT 1 FROM public.lead_enrichment_queue a WHERE a.lead_id = l.id AND a.status IN ('pending', 'processing'))
    ORDER BY array_position(p_lead_ids, l.id)
    LIMIT v_limit - v_used
  ), ins AS (
    INSERT INTO public.lead_enrichment_queue (org_id, lead_id, priority, quota_month)
    SELECT p_org_id, cand.id, least(greatest(COALESCE(p_priority, 0), -100), 100), v_month FROM cand
    ON CONFLICT (lead_id) WHERE status IN ('pending', 'processing') DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_enqueued FROM ins;

  IF v_enqueued > 0 THEN
    UPDATE public.lead_enrichment_usage_monthly SET count = count + v_enqueued WHERE org_id = p_org_id AND month_start = v_month;
  END IF;

  RETURN jsonb_build_object('ok', true, 'enqueued', v_enqueued, 'quota_limit', v_limit, 'quota_used', v_used + v_enqueued);
END;
$$;

-- ── 8) reivindicar trabalho (worker) ────────────────────────────────────────────────────────────────────────────────────────────
-- attempts sobe a CADA claim (inclusive o reaproveitamento de 'processing' preso há >2 min): uma linha que derruba o worker toda vez
-- chega a attempts > max_attempts e o worker a encerra sem buscar nada — nada de laço eterno (a 461 não contava e podia repetir).
-- O site é lido do lead AGORA: lead apagado por LGPD devolve website NULL e o worker pula.
CREATE OR REPLACE FUNCTION public.claim_lead_enrichment_requests(p_batch_size integer DEFAULT 5)
RETURNS TABLE (queue_id uuid, org_id uuid, lead_id uuid, website text, attempts integer, max_attempts integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  -- Justo entre organizações: a 1ª linha de cada org vem antes da 2ª de qualquer uma (round-robin por org, como
  -- get_due_campaign_batches_fair). FIFO global deixaria uma org com 500 leads na fila segurando as outras por horas.
  -- O ranking fica numa CTE própria porque FOR UPDATE não vale na mesma consulta de uma função de janela.
  WITH ranked AS (
    SELECT q.id, q.priority, q.created_at,
           row_number() OVER (PARTITION BY q.org_id ORDER BY q.priority DESC, q.created_at ASC) AS rn
    FROM public.lead_enrichment_queue q
    WHERE (q.status = 'pending' AND (q.next_attempt_at IS NULL OR q.next_attempt_at <= now()))
       OR (q.status = 'processing' AND q.claimed_at < now() - interval '2 minutes')
  ), picked AS MATERIALIZED (
    SELECT q.id FROM public.lead_enrichment_queue q
    JOIN ranked r ON r.id = q.id
    -- A elegibilidade é REPETIDA aqui, sobre `q` (não basta a de `ranked`): em READ COMMITTED, se outro worker reivindicou a linha depois
    -- do snapshot deste e antes do lock, o recheck do FOR UPDATE reavalia só `q` — sem este predicado a linha (já 'processing' e fresca)
    -- passaria e seria reivindicada DE NOVO (attempts+1 e dois workers lendo o mesmo site de terceiro).
    WHERE (q.status = 'pending' AND (q.next_attempt_at IS NULL OR q.next_attempt_at <= now()))
       OR (q.status = 'processing' AND q.claimed_at < now() - interval '2 minutes')
    ORDER BY r.rn ASC, r.priority DESC, r.created_at ASC
    LIMIT greatest(least(COALESCE(p_batch_size, 5), 20), 1)
    FOR UPDATE OF q SKIP LOCKED
  ), upd AS (
    UPDATE public.lead_enrichment_queue q
    SET status = 'processing', claimed_at = now(), attempts = q.attempts + 1
    FROM picked WHERE q.id = picked.id
    RETURNING q.id, q.org_id, q.lead_id, q.attempts, q.max_attempts
  )
  -- LEFT JOIN: lead excluído (a fila não tem FK) ou apagado por LGPD => website NULL e o worker encerra a linha (skipped/no_website)
  SELECT u.id, u.org_id, u.lead_id, CASE WHEN l.lgpd_erased_at IS NULL THEN l.website END, u.attempts, u.max_attempts
  FROM upd u LEFT JOIN public.leads l ON l.id = u.lead_id AND l.org_id = u.org_id;
END;
$$;

-- ── 9) concluir (worker): aplica, move a fila, estorna a cota e grava o log numa transação só ─────────────────────────────────────
-- p_outcome: done (site lido) | skipped (não dá para ler, permanente) | retry (falha passageira) | failed (desistiu).
-- p_attempt: a tentativa que o worker reivindicou (attempts do claim). Se a linha já foi reivindicada de novo (reaproveitamento de
-- 'processing' preso), o resultado de um worker LENTO é recusado em vez de atropelar o do worker atual. Declarado já aqui: acrescentar
-- o parâmetro depois criaria uma sobrecarga com EXECUTE aberto (CLAUDE.md, migration 564).
-- Ordem de locks: fila (FOR UPDATE, sem modificar) -> lead -> contador -> SÓ ENTÃO UPDATE da fila (ver enqueue).
--
-- Estorno da vaga: só quando NENHUM pedido chegou ao site de terceiro (URL inválida, rede social, plataforma, DNS, host bloqueado)
-- ou o motivo é nosso (worker, pagamento, lead apagado/optou por sair). Se o site foi tocado (robots, 4xx, TLS, timeout...) a vaga
-- fica gasta: estornar tudo faria "enfileira -> lê robots -> pula -> estorna" custar zero e abriria sondagem ilimitada de sites alheios.
CREATE OR REPLACE FUNCTION public.settle_lead_enrichment(
  p_queue_id uuid, p_attempt integer, p_outcome text, p_reason text DEFAULT NULL, p_contacts jsonb DEFAULT NULL,
  p_pages integer DEFAULT NULL, p_bytes integer DEFAULT NULL, p_duration_ms integer DEFAULT NULL, p_retry_in_seconds integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  -- worker_timeout NÃO está aqui: as tentativas que o esgotaram já tocaram o site (e um site que derruba o worker de propósito não pode ler de graça)
  c_refund_reasons CONSTANT text[] := ARRAY['invalid_url', 'social_site', 'platform_site', 'no_website', 'bad_url', 'bad_port',
    'blocked_host', 'unresolved', 'lead_gone', 'lead_opted_out', 'payment_required', 'org_not_enabled', 'worker_error'];
  -- motivos que não dizem nada sobre o SITE: não marcam o lead como "tentado" (senão a janela de 30 dias o trancaria depois de o
  -- pagamento voltar, de a organização entrar no lançamento ou de o worker se recuperar)
  c_no_mark_reasons CONSTANT text[] := ARRAY['payment_required', 'org_not_enabled', 'worker_timeout', 'worker_error'];
  v_q       public.lead_enrichment_queue%ROWTYPE;
  v_outcome text := p_outcome;
  v_reason  text := CASE WHEN p_reason ~ '^[a-z0-9_]{1,60}$' THEN p_reason END;
  v_apply   jsonb := '{}'::jsonb;
  v_socials integer := 0;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('done', 'skipped', 'retry', 'failed') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_outcome');
  END IF;

  SELECT * INTO v_q FROM public.lead_enrichment_queue
  WHERE id = p_queue_id AND status = 'processing' AND attempts = p_attempt FOR UPDATE;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.lead_enrichment_queue WHERE id = p_queue_id AND status = 'processing') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'stale_attempt');
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'not_processing');
  END IF;

  IF v_outcome = 'retry' THEN
    IF v_q.attempts < v_q.max_attempts THEN
      UPDATE public.lead_enrichment_queue SET
        status = 'pending', claimed_at = NULL, result_reason = v_reason,
        next_attempt_at = now() + make_interval(secs => least(greatest(COALESCE(p_retry_in_seconds, (60 * (2 ^ (v_q.attempts - 1)))::integer), 30), 3600))
      WHERE id = v_q.id;
      PERFORM public._log_lead_enrichment(v_q.org_id, v_q.lead_id, 'retry', v_reason, p_pages, p_bytes, p_duration_ms, false, 0);
      RETURN jsonb_build_object('ok', true, 'status', 'pending');
    END IF;
    v_outcome := 'failed';
    v_reason := COALESCE(v_reason, 'retry_exhausted');
  END IF;

  IF v_outcome = 'done' THEN
    v_apply := public._apply_lead_site_contacts(v_q.lead_id, v_q.org_id, COALESCE(p_contacts, '{}'::jsonb));
    IF (v_apply ->> 'lead_gone')::boolean THEN
      v_outcome := 'skipped';
      v_reason := 'lead_gone';
    ELSIF (v_apply ->> 'blocked') IS NOT NULL THEN
      v_outcome := 'skipped';
      v_reason := v_apply ->> 'blocked';
    ELSIF COALESCE((v_apply ->> 'deduped')::boolean, false) THEN
      -- contato já presente em outro lead da org: o lead é marcado como lido ('found'/'empty'), mas o motivo fica VISÍVEL no log e na
      -- fila (franquia legítima que perdeu o e-mail repetido deixa rastro, em vez de um "empty" sem explicação)
      v_reason := 'contact_in_org';
    END IF;
  ELSIF v_reason IS NULL OR NOT (v_reason = ANY (c_no_mark_reasons)) THEN
    -- marca a tentativa no lead para o mesmo site morto não voltar à fila todo dia (a janela de 30 dias do enqueue)
    UPDATE public.leads SET site_enriched_at = now(), site_enriched_result = v_outcome
    WHERE id = v_q.lead_id AND org_id = v_q.org_id AND lgpd_erased_at IS NULL;
  END IF;

  -- a vaga volta ao mês em que foi cobrada, mas só nos casos sem contato com o site de terceiro (ver o cabeçalho). Um 'done' que virou
  -- skipped (lead apagado/descadastrado DEPOIS da leitura) já leu o site: não estorna, senão criar+apagar o lead logo após o claim
  -- (API pública) daria leitura grátis de site alheio.
  IF v_outcome <> 'done' AND p_outcome <> 'done' AND v_reason = ANY (c_refund_reasons) THEN
    UPDATE public.lead_enrichment_usage_monthly SET count = greatest(count - 1, 0)
    WHERE org_id = v_q.org_id AND month_start = v_q.quota_month;
  END IF;

  UPDATE public.lead_enrichment_queue SET status = v_outcome, completed_at = now(), claimed_at = NULL, result_reason = v_reason
  WHERE id = v_q.id;

  v_socials := (CASE WHEN (v_apply ->> 'instagram')::boolean THEN 1 ELSE 0 END)
             + (CASE WHEN (v_apply ->> 'facebook')::boolean THEN 1 ELSE 0 END)
             + (CASE WHEN (v_apply ->> 'linkedin')::boolean THEN 1 ELSE 0 END)
             + (CASE WHEN (v_apply ->> 'whatsapp')::boolean THEN 1 ELSE 0 END);
  PERFORM public._log_lead_enrichment(v_q.org_id, v_q.lead_id, v_outcome, v_reason, p_pages, p_bytes, p_duration_ms,
                                      COALESCE((v_apply ->> 'email')::boolean, false), v_socials);

  RETURN jsonb_build_object('ok', true, 'status', v_outcome, 'applied', v_apply);
END;
$$;

-- ── 10) privilégios das funções: PUBLIC, anon e authenticated NOMEADOS (REVOKE de uma só é no-op silencioso aqui) ────────────────
REVOKE ALL ON FUNCTION public._log_lead_enrichment(uuid, uuid, text, text, integer, integer, integer, boolean, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._apply_lead_site_contacts(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_lead_enrichment_requests(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_lead_enrichment(uuid, integer, text, text, jsonb, integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_lead_enrichment_requests(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_lead_enrichment(uuid, integer, text, text, jsonb, integer, integer, integer, integer) TO service_role;
-- As duas funções reescritas abaixo/acima mantêm o ACL (CREATE OR REPLACE com a mesma assinatura não o altera), mas reafirmá-lo aqui
-- deixa a migration auto-contida e o DO final o confere (precedentes 586 e 603). plan_resource_limit é chamada por authenticated em RLS/RPC.
REVOKE ALL ON FUNCTION public.erase_lead_data(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erase_lead_data(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.plan_resource_limit(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.plan_resource_limit(text, text) TO authenticated, service_role;

-- ── 11) LGPD: apagar o lead leva junto o que o site trouxe ────────────────────────────────────────────────────────────────────────
-- Definição VIVA de 2026-10-08 (já com a 586 e a 603), colada inteira + as colunas novas + UMA mudança de ordem: o lead é TRAVADO
-- (FOR NO KEY UPDATE) logo no início. Sem isso, um settle(done) ainda não commitado já gravou o e-mail e o gatilho de webhook inseriu
-- a entrega com o e-mail no payload; este apagamento não a enxergava (DELETE de api_webhook_deliveries), esperava o commit só no
-- UPDATE final e deixava a entrega — reenviável por 30 dias — com o dado de quem pediu o apagamento. Travando primeiro, o apagamento
-- espera o settle terminar e então VÊ e apaga a entrega; e se o apagamento vier antes, o `_apply` do settle acha o lead apagado
-- (lead_gone) e não grava nada. A fila NÃO é tocada aqui: a linha pendente do lead apagado é encerrada pelo worker (claim devolve
-- website NULL -> skipped -> vaga estornada), sem lock de fila neste caminho (nenhum ciclo com o settle, que trava fila -> lead).
CREATE OR REPLACE FUNCTION public.erase_lead_data(p_lead_id uuid, p_requesting_org_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_msgs_deleted    INTEGER;
  v_links_deleted   INTEGER;
  v_groups_removed  INTEGER;
  v_ai_msgs_deleted INTEGER;
  v_webhooks_deleted INTEGER;
  v_idem_deleted    INTEGER;
  v_identity_msgs_deleted INTEGER := 0;
  v_identities_deleted    INTEGER;
BEGIN
  -- NOVO (605): trava o lead primeiro (ver o cabeçalho desta seção). Substitui o IF NOT EXISTS, que só olhava.
  PERFORM 1 FROM public.leads
  WHERE id = p_lead_id AND org_id = p_requesting_org_id
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Lead não encontrado ou sem permissão');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.leads
    WHERE id = p_lead_id AND lgpd_erased_at IS NOT NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Lead já foi apagado anteriormente');
  END IF;

  DELETE FROM public.whatsapp_messages
  WHERE lead_id = p_lead_id AND org_id = p_requesting_org_id;
  GET DIAGNOSTICS v_msgs_deleted = ROW_COUNT;

  -- NOVO (603, BSUID): mensagens que carregam o BSUID do lead mesmo com lead_id
  -- NULL (o DELETE acima só enxerga lead_id) e as próprias identidades. Tem de
  -- vir ANTES de apagar as identidades (a busca usa os BSUIDs delas). O BSUID
  -- pai só conta quando a mensagem não tem BSUID próprio, para não varrer
  -- mensagens de outro registro da mesma pessoa que tenham o BSUID dele.
  -- Só roda se o lead TEM identidades (revisão da Task 30): quase todo lead (pré-BSUID,
  -- Evolution) não tem, e este DELETE varre as mensagens da org inteira -- a anonimização
  -- automática chama esta função até 2000x por dia.
  IF EXISTS (
    SELECT 1 FROM public.lead_whatsapp_identities i
    WHERE i.lead_id = p_lead_id AND i.org_id = p_requesting_org_id
  ) THEN
    DELETE FROM public.whatsapp_messages m
    WHERE m.org_id = p_requesting_org_id
      AND (
        m.contact_bsuid IN (
          SELECT i.bsuid FROM public.lead_whatsapp_identities i
          WHERE i.lead_id = p_lead_id AND i.org_id = p_requesting_org_id
        )
        OR (m.contact_bsuid IS NULL AND m.contact_parent_bsuid IN (
          SELECT i.parent_bsuid FROM public.lead_whatsapp_identities i
          WHERE i.lead_id = p_lead_id AND i.org_id = p_requesting_org_id AND i.parent_bsuid IS NOT NULL
        ))
      );
    GET DIAGNOSTICS v_identity_msgs_deleted = ROW_COUNT;
  END IF;

  DELETE FROM public.lead_whatsapp_identities
  WHERE lead_id = p_lead_id AND org_id = p_requesting_org_id;
  GET DIAGNOSTICS v_identities_deleted = ROW_COUNT;

  DELETE FROM public.email_tracking_links
  WHERE org_id = p_requesting_org_id
    AND id IN (
      SELECT etl.id FROM public.email_tracking_links etl
      JOIN public.campaign_recipients cr ON cr.id = etl.recipient_id
      WHERE cr.lead_id = p_lead_id
    );
  GET DIAGNOSTICS v_links_deleted = ROW_COUNT;

  DELETE FROM public.lead_group_members
  WHERE lead_id = p_lead_id AND org_id = p_requesting_org_id;
  GET DIAGNOSTICS v_groups_removed = ROW_COUNT;

  -- Conteúdo integral das conversas lead↔agente de IA — nunca era removido
  -- porque a linha do lead nunca é deletada (só anonimizada).
  DELETE FROM public.ai_agent_messages
  WHERE lead_id = p_lead_id AND org_id = p_requesting_org_id;
  GET DIAGNOSTICS v_ai_msgs_deleted = ROW_COUNT;

  -- Os eventos de webhook (lead.*, message.received, form.submitted) guardam o
  -- dado pessoal INTEIRO por até 30 dias, e uma entrega pode ser REENVIADA pela
  -- API depois do apagamento; as respostas idempotentes (ex.: POST /leads) ficam
  -- 24 h. Tudo que cita o lead sai junto.
  DELETE FROM public.api_webhook_deliveries
  WHERE org_id = p_requesting_org_id
    AND payload::text LIKE '%' || p_lead_id::text || '%';
  GET DIAGNOSTICS v_webhooks_deleted = ROW_COUNT;

  DELETE FROM public.api_idempotency_keys
  WHERE org_id = p_requesting_org_id
    AND response_body::text LIKE '%' || p_lead_id::text || '%';
  GET DIAGNOSTICS v_idem_deleted = ROW_COUNT;

  UPDATE public.leads SET
    name                    = 'Dados removidos (LGPD)',
    email                   = NULL,
    phone                   = NULL,
    email_source            = NULL,
    company_name            = NULL,
    company_size            = NULL,
    company_cnae            = NULL,
    company_state           = NULL,
    company_status          = NULL,
    company_legal_nature    = NULL,
    company_founded_at      = NULL,
    company_capital_social  = NULL,
    company_tax_regime      = NULL,
    cnpj                    = NULL,
    address                 = NULL,
    city                    = NULL,
    state                   = NULL,
    website                 = NULL,
    -- NOVO (605): o que o enriquecimento pelo site gravou
    instagram_url           = NULL,
    facebook_url            = NULL,
    linkedin_url            = NULL,
    whatsapp_link           = NULL,
    site_enriched_at        = NULL,
    site_enriched_result    = NULL,
    rating                  = NULL,
    photo_url               = NULL,
    ai_notes                = NULL,
    notes                   = NULL,
    custom_fields           = '{}',
    tags                    = '{}',
    unsubscribed_whatsapp   = TRUE,
    unsubscribed_email      = TRUE,
    unsubscribed_at         = COALESCE(unsubscribed_at, NOW()),
    unsubscribed_reason     = 'lgpd_erasure',
    -- NOVO (586): nos leads de formulário o source_id é 'form_<id do formulário>_<e-mail ou telefone>' -- o dado
    -- pessoal continuava no banco depois do apagamento, e o lookup de reenvio do formulário (source_id) reaproveitava
    -- o lead anonimizado. Só source = 'form': nas outras origens o source_id é identificador da empresa/lugar.
    source_id               = CASE WHEN source = 'form' THEN NULL ELSE source_id END,
    lgpd_erased_at          = NOW()
  WHERE id = p_lead_id AND org_id = p_requesting_org_id;

  RETURN jsonb_build_object(
    'ok',                 true,
    'lead_id',            p_lead_id,
    'messages_deleted',   v_msgs_deleted,
    'tracking_deleted',   v_links_deleted,
    'groups_removed',     v_groups_removed,
    'ai_messages_deleted', v_ai_msgs_deleted,
    'webhook_deliveries_deleted', v_webhooks_deleted,
    'idempotency_deleted', v_idem_deleted,
    'identity_messages_deleted', v_identity_msgs_deleted,
    'identities_deleted', v_identities_deleted,
    'erased_at',          NOW()
  );
END;
$$;

-- ── 12) crons: heartbeat (rede de segurança da cadeia de auto-reagendamento do worker) e limpeza ────────────────────────────────────
-- unschedule POR ID (CLAUDE.md): cron.unschedule('nome') é no-op silencioso quando o job pertence a outro usuário.
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('dizpara-lead-enrichment-heartbeat', 'dizpara-lead-enrichment-cleanup');

SELECT cron.schedule(
  'dizpara-lead-enrichment-heartbeat',
  '* * * * *',
  $cron$
  with cfg as (
    select
      (select decrypted_secret from vault.decrypted_secrets where name = 'storage_supabase_url' limit 1) as url,
      (select decrypted_secret from vault.decrypted_secrets where name = 'internal_function_token' limit 1) as token
  )
  select net.http_post(
    url := cfg.url || '/functions/v1/enrich-lead-website',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Internal-Token', cfg.token),
    -- o worker trabalha até ~40 s por invocação; o padrão do pg_net (5 s) fecharia a conexão no meio (o runtime mata aos 60 s)
    timeout_milliseconds := 55000
  )
  from cfg
  where cfg.url is not null
    and cfg.token is not null
    and exists (
      select 1 from public.lead_enrichment_queue
      where (status = 'pending' and (next_attempt_at is null or next_attempt_at <= now()))
         or (status = 'processing' and claimed_at < now() - interval '2 minutes')
    )
  $cron$
);

SELECT cron.schedule(
  'dizpara-lead-enrichment-cleanup',
  '10 4 * * *',
  $$
  delete from public.lead_enrichment_queue where status in ('done', 'skipped', 'failed') and completed_at < now() - interval '7 days';
  delete from public.lead_enrichment_usage_log where created_at < now() - interval '90 days';
  delete from public.lead_enrichment_usage_monthly where month_start < (date_trunc('month', now() at time zone 'America/Sao_Paulo') - interval '13 months')::date;
  $$
);

-- ── 13) verificação: a migration falha inteira se algum privilégio ficou aberto ──────────────────────────────────────────────────
DO $$
DECLARE
  t text;
  f text;
  r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['lead_enrichment_usage_monthly', 'lead_enrichment_queue', 'lead_enrichment_usage_log'] LOOP
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_table_privilege(r, 'public.' || t, 'SELECT') OR has_table_privilege(r, 'public.' || t, 'INSERT')
         OR has_table_privilege(r, 'public.' || t, 'UPDATE') OR has_table_privilege(r, 'public.' || t, 'DELETE') THEN
        RAISE EXCEPTION '605: % ainda tem acesso a public.%', r, t;
      END IF;
    END LOOP;
  END LOOP;

  FOREACH f IN ARRAY ARRAY[
    'public._log_lead_enrichment(uuid, uuid, text, text, integer, integer, integer, boolean, integer)',
    'public._apply_lead_site_contacts(uuid, uuid, jsonb)',
    'public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean)',
    'public.claim_lead_enrichment_requests(integer)',
    'public.settle_lead_enrichment(uuid, integer, text, text, jsonb, integer, integer, integer, integer)',
    'public.erase_lead_data(uuid, uuid)'
  ] LOOP
    FOREACH r IN ARRAY ARRAY['public', 'anon', 'authenticated'] LOOP
      IF has_function_privilege(r, f, 'EXECUTE') THEN
        RAISE EXCEPTION '605: % ainda executa %', r, f;
      END IF;
    END LOOP;
  END LOOP;

  FOREACH f IN ARRAY ARRAY[
    'public.enqueue_lead_enrichment(uuid, uuid[], integer, boolean)',
    'public.claim_lead_enrichment_requests(integer)',
    'public.settle_lead_enrichment(uuid, integer, text, text, jsonb, integer, integer, integer, integer)',
    'public.erase_lead_data(uuid, uuid)'
  ] LOOP
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION '605: service_role perdeu o EXECUTE de %', f;
    END IF;
  END LOOP;

  IF (SELECT count(*) FROM cron.job WHERE jobname = 'dizpara-lead-enrichment-heartbeat') <> 1
     OR (SELECT count(*) FROM cron.job WHERE jobname = 'dizpara-lead-enrichment-cleanup') <> 1 THEN
    RAISE EXCEPTION '605: esperava exatamente 1 job de cron de cada nome';
  END IF;
  -- plan_resource_limit: 1 valor de CADA um dos 15 ramos (14 antigos + o novo) — o CASE colado à mão é a armadilha das migrations 230/417
  IF public.plan_resource_limit('pro', 'lead_enrichment_monthly') <> 2600
     OR public.plan_resource_limit('inicial', 'email_configs') <> 2
     OR public.plan_resource_limit('business', 'whatsapp_instances') <> 5
     OR public.plan_resource_limit('pro', 'flow_automations') <> 10
     OR public.plan_resource_limit('business', 'triggers') <> 25
     OR public.plan_resource_limit('business', 'radar_monitors') <> 9999
     OR public.plan_resource_limit('pro', 'campaign_schedules') <> 10
     OR public.plan_resource_limit('inicial', 'whatsapp_templates') <> 10
     OR public.plan_resource_limit('pro', 'official_automations') <> 5
     OR public.plan_resource_limit('pro', 'pipeline_followup_rules') <> 3
     OR public.plan_resource_limit('business', 'pipeline_followup_volume_monthly') <> 2000
     OR public.plan_resource_limit('basico', 'automation_send_volume_monthly') <> 150
     OR public.plan_resource_limit('pro', 'flow_send_volume_monthly') <> 3000
     OR public.plan_resource_limit('business', 'api_tokens') <> 20
     OR public.plan_resource_limit('inicial', 'api_webhook_endpoints') <> 3
     OR public.plan_resource_limit('pro', 'recurso_inexistente') <> 0 THEN
    RAISE EXCEPTION '605: plan_resource_limit não bate com o esperado (CASE colado errado?)';
  END IF;
  IF has_function_privilege('anon', 'public.plan_resource_limit(text, text)', 'EXECUTE')
     OR has_function_privilege('public', 'public.plan_resource_limit(text, text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.plan_resource_limit(text, text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.plan_resource_limit(text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION '605: ACL de plan_resource_limit mudou';
  END IF;
END $$;

RESET lock_timeout;
NOTIFY pgrst, 'reload schema';
