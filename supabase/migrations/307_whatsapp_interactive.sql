-- =============================================================================
-- Migration 307: Mensagens interativas do WhatsApp (Evolution API 2.4.0-rc2)
-- Criado em: 2026-07-27
--
-- Tudo aditivo, IF NOT EXISTS, sem NOT NULL sem default. Nenhuma linha
-- existente muda de comportamento — interactive/interactive_* começam NULL
-- em todas as campanhas/steps/recipients já criados.
--
-- Confirmado antes de escrever: PostgreSQL 15.8 em produção — ADD COLUMN
-- NOT NULL DEFAULT é metadata-only (seguro, sem reescrever a tabela).
--
-- Blocos:
--   1. campaigns.interactive / campaign_steps.interactive (+ CHECK de forma)
--   2. campaign_recipients — rastreio de degradação e do tipo enviado
--   3. whatsapp_messages — resposta estruturada do lead + eco outbound legível
--   4. campaign_button_events — métrica de clique (Fase 8)
--   5. Cota diária de interativas (reusa instance_daily_quotas, migration 206)
--   6. Cleanup de storage — extensão OBRIGATÓRIA antes de existir qualquer
--      carrossel, senão o cron de órfãos (migration 160) apaga imagens ativas
--   7. Feature flag por org (rollout controlado — Fase 1.5, movida pra cá)
-- =============================================================================

-- =============================================================================
-- Bloco 1: payload interativo em campanhas e steps
-- =============================================================================

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS interactive jsonb;

ALTER TABLE public.campaign_steps
  ADD COLUMN IF NOT EXISTS interactive jsonb;

-- CHECK de FORMA apenas (v/kind) — validação de conteúdo real é em TS
-- (_shared/interactive-validate.ts), compartilhada com o frontend. NOT VALID
-- evita varrer a tabela inteira; todas as linhas hoje são NULL, então o
-- VALIDATE seguinte é instantâneo.
ALTER TABLE public.campaigns
  ADD CONSTRAINT campaigns_interactive_shape CHECK (
    interactive IS NULL OR (
      jsonb_typeof(interactive) = 'object'
      AND interactive->>'v' = '1'
      AND interactive->>'kind' IN ('reply','cta','pix','list','carousel','poll','location','contact')
    )
  ) NOT VALID;
ALTER TABLE public.campaigns VALIDATE CONSTRAINT campaigns_interactive_shape;

ALTER TABLE public.campaign_steps
  ADD CONSTRAINT campaign_steps_interactive_shape CHECK (
    interactive IS NULL OR (
      jsonb_typeof(interactive) = 'object'
      AND interactive->>'v' = '1'
      AND interactive->>'kind' IN ('reply','cta','pix','list','carousel','poll','location','contact')
    )
  ) NOT VALID;
ALTER TABLE public.campaign_steps VALIDATE CONSTRAINT campaign_steps_interactive_shape;

-- =============================================================================
-- Bloco 2: campaign_recipients — rastreio de degradação e do tipo enviado
-- =============================================================================

ALTER TABLE public.campaign_recipients
  ADD COLUMN IF NOT EXISTS interactive_kind text,
  ADD COLUMN IF NOT EXISTS interactive_degraded boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS interactive_degraded_reason text;

CREATE INDEX IF NOT EXISTS campaign_recipients_degraded_idx
  ON public.campaign_recipients(campaign_id) WHERE interactive_degraded;

-- =============================================================================
-- Bloco 3: whatsapp_messages — resposta estruturada + eco outbound legível
-- =============================================================================

ALTER TABLE public.whatsapp_messages
  ADD COLUMN IF NOT EXISTS interactive_reply jsonb,
  ADD COLUMN IF NOT EXISTS interactive_sent jsonb;

CREATE INDEX IF NOT EXISTS wa_messages_interactive_reply_idx
  ON public.whatsapp_messages((interactive_reply->>'id'))
  WHERE interactive_reply IS NOT NULL;

-- =============================================================================
-- Bloco 4: campaign_button_events — métrica de clique (Fase 8, base do dado)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.campaign_button_events (
  id               uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  org_id           uuid        NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  campaign_id      uuid        NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  recipient_id     uuid        REFERENCES public.campaign_recipients(id) ON DELETE SET NULL,
  button_id        text        NOT NULL,
  button_label     text        NOT NULL,
  declared_intent  text,       -- 'interessado'|'sem_interesse'|'talvez'|'falar_humano'|'parar', null se não mapeado
  clicked_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_campaign_button_events_campaign
  ON public.campaign_button_events (campaign_id, button_id);
CREATE INDEX IF NOT EXISTS idx_campaign_button_events_org_created
  ON public.campaign_button_events (org_id, clicked_at DESC);

ALTER TABLE public.campaign_button_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "campaign_button_events_select" ON public.campaign_button_events
  FOR SELECT
  TO authenticated
  USING (org_id = public.my_org_id());

-- Sem policy de INSERT — só service_role (whatsapp-webhook) escreve.
REVOKE ALL ON public.campaign_button_events FROM PUBLIC;
GRANT SELECT ON public.campaign_button_events TO authenticated;

-- =============================================================================
-- Bloco 5: cota diária de interativas — reusa instance_daily_quotas (206)
--
-- Coluna própria (interactive_reserved), NÃO o `reserved` existente — são
-- limites conceitualmente diferentes (teto de campanha vs. teto específico
-- de interativas por chip). Mesma tabela, mesma PK, mesma RLS, mesmo cron de
-- retenção de 7 dias já agendado em 206 — só a coluna é nova.
--
-- Check-then-consume (não consume-antes): check_interactive_quota é chamada
-- ANTES do POST pra Evolution; consume_interactive_quota só DEPOIS do 200 OK.
-- Evita queimar cota quando a Evolution está fora do ar.
-- =============================================================================

ALTER TABLE public.instance_daily_quotas
  ADD COLUMN IF NOT EXISTS interactive_reserved integer NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.check_interactive_quota(
  p_instance_id uuid, p_today date, p_cap int
)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT interactive_reserved < p_cap
     FROM public.instance_daily_quotas
     WHERE instance_id = p_instance_id AND quota_date = p_today),
    true -- linha ainda não existe hoje pra esta instância → 0 usado, sempre permite
  );
$$;

CREATE OR REPLACE FUNCTION public.consume_interactive_quota(
  p_instance_id uuid, p_today date
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  INSERT INTO public.instance_daily_quotas (instance_id, quota_date, interactive_reserved)
  VALUES (p_instance_id, p_today, 1)
  ON CONFLICT (instance_id, quota_date) DO UPDATE
    SET interactive_reserved = public.instance_daily_quotas.interactive_reserved + 1;
END;
$$;

REVOKE ALL ON FUNCTION public.check_interactive_quota(uuid,date,int) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_interactive_quota(uuid,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_interactive_quota(uuid,date,int) TO service_role;
GRANT EXECUTE ON FUNCTION public.consume_interactive_quota(uuid,date) TO service_role;

-- =============================================================================
-- Bloco 6: cleanup de storage — estender ANTES de existir qualquer carrossel
--
-- O scan de órfãos (migration 160, enqueue_orphan_campaign_media) só olha
-- campaigns.media_url e campaign_steps.media_url. Uma imagem referenciada só
-- em `interactive->'carousel'->'cards'[i]->>'imageUrl'` seria considerada
-- órfã e DELETADA pelo cron de segunda-feira 04:00 UTC — perda de dados
-- silenciosa, uma semana depois do deploy. Isso entra nesta migration, antes
-- de o Fase 13 (carrossel) sequer existir no produto.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.interactive_image_urls(p_interactive jsonb)
RETURNS SETOF text
LANGUAGE sql IMMUTABLE
AS $$
  SELECT card->>'imageUrl'
  FROM jsonb_array_elements(COALESCE(p_interactive->'carousel'->'cards', '[]'::jsonb)) AS card
  WHERE COALESCE(card->>'imageUrl', '') <> ''
$$;

-- Triggers de cleanup recriados com "OF media_url, interactive" — a cláusula
-- OF original ("OF media_url") não dispararia quando só `interactive` muda,
-- deixando imagens de carrossel removidas/trocadas sem enfileirar limpeza.
CREATE OR REPLACE FUNCTION public.trg_fn_campaigns_media_cleanup()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_url text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.enqueue_storage_delete('campaign-media', OLD.media_url);
    FOR v_url IN SELECT public.interactive_image_urls(OLD.interactive) LOOP
      PERFORM public.enqueue_storage_delete('campaign-media', v_url);
    END LOOP;

  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.media_url IS DISTINCT FROM NEW.media_url THEN
      PERFORM public.enqueue_storage_delete('campaign-media', OLD.media_url);
    END IF;
    IF OLD.interactive IS DISTINCT FROM NEW.interactive THEN
      -- Enfileira só as imagens que SAÍRAM do payload (estavam em OLD, não estão em NEW)
      FOR v_url IN
        SELECT u FROM public.interactive_image_urls(OLD.interactive) u
        WHERE u NOT IN (SELECT public.interactive_image_urls(NEW.interactive))
      LOOP
        PERFORM public.enqueue_storage_delete('campaign-media', v_url);
      END LOOP;
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_campaigns_media_cleanup ON public.campaigns;
CREATE TRIGGER trg_campaigns_media_cleanup
  AFTER DELETE OR UPDATE OF media_url, interactive ON public.campaigns
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_campaigns_media_cleanup();

CREATE OR REPLACE FUNCTION public.trg_fn_campaign_steps_media_cleanup()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_url text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.enqueue_storage_delete('campaign-media', OLD.media_url);
    FOR v_url IN SELECT public.interactive_image_urls(OLD.interactive) LOOP
      PERFORM public.enqueue_storage_delete('campaign-media', v_url);
    END LOOP;

  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.media_url IS DISTINCT FROM NEW.media_url THEN
      PERFORM public.enqueue_storage_delete('campaign-media', OLD.media_url);
    END IF;
    IF OLD.interactive IS DISTINCT FROM NEW.interactive THEN
      FOR v_url IN
        SELECT u FROM public.interactive_image_urls(OLD.interactive) u
        WHERE u NOT IN (SELECT public.interactive_image_urls(NEW.interactive))
      LOOP
        PERFORM public.enqueue_storage_delete('campaign-media', v_url);
      END LOOP;
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_campaign_steps_media_cleanup ON public.campaign_steps;
CREATE TRIGGER trg_campaign_steps_media_cleanup
  AFTER DELETE OR UPDATE OF media_url, interactive ON public.campaign_steps
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_campaign_steps_media_cleanup();

-- Scan de órfãos: + 2 NOT EXISTS cobrindo imagens de carrossel em campanhas E steps.
CREATE OR REPLACE FUNCTION public.enqueue_orphan_campaign_media()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INT := 0;
BEGIN
  INSERT INTO public.pending_storage_deletes (bucket, file_path)
  SELECT 'campaign-media', o.name
  FROM storage.objects o
  WHERE o.bucket_id = 'campaign-media'
    AND o.created_at < NOW() - INTERVAL '2 hours'
    AND NOT EXISTS (
      SELECT 1 FROM public.campaigns c
      WHERE c.media_url LIKE '%campaign-media/' || o.name
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.campaign_steps cs
      WHERE cs.media_url LIKE '%campaign-media/' || o.name
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.campaigns c, public.interactive_image_urls(c.interactive) u
      WHERE u LIKE '%campaign-media/' || o.name
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.campaign_steps cs, public.interactive_image_urls(cs.interactive) u
      WHERE u LIKE '%campaign-media/' || o.name
    )
  ON CONFLICT (bucket, file_path) DO NOTHING;

  GET DIAGNOSTICS v_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'orphans_enqueued', v_count,
    'scanned_at',       NOW()
  );
END;
$$;

-- =============================================================================
-- Bloco 7: feature flag por org (rollout controlado, sem trial em prod ainda)
--
-- Sem migration própria (Fase 1.5 original) porque não havia consumidor até
-- agora. Default false — liberação é canário manual (1 org), não automática.
-- =============================================================================

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS interactive_messages_enabled boolean NOT NULL DEFAULT false;

-- NOTIFY pgrst pra recarregar o schema cache (padrão do projeto após mudança de coluna/função)
NOTIFY pgrst, 'reload schema';
