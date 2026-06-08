-- ─────────────────────────────────────────────────────────────────────────────
-- 160: Limpeza automática de mídia do Supabase Storage
--
-- PROBLEMA:
--   Arquivos do bucket "campaign-media" nunca eram deletados — nem ao excluir
--   a campanha, nem ao trocar a mídia por outra, nem ao excluir um step de
--   sequência. O bucket crescia indefinidamente.
--
-- COBERTURA:
--   1. Trigger em campaigns DELETE  → enfileira media_url da campanha
--   2. Trigger em campaigns UPDATE  → enfileira OLD.media_url quando troca de arquivo
--   3. Trigger em campaign_steps DELETE/UPDATE → mesma lógica para steps de sequência
--   4. Cron semanal de órfãos       → varre storage.objects e enfileira o que não
--                                      tem referência em campaigns ou campaign_steps
--   5. Cron horário                 → processa a fila chamando a Storage API via pg_net
--
-- ⚠️  SETUP OBRIGATÓRIO APÓS DEPLOY (executar uma vez no SQL Editor do Supabase):
--
--   ALTER DATABASE postgres SET app.supabase_url = 'https://SEU-REF.supabase.co';
--   ALTER DATABASE postgres SET app.service_role_key = 'eyJ...sua-service-role-key...';
--   SELECT pg_reload_conf();
--
-- ─────────────────────────────────────────────────────────────────────────────

-- Extensão para chamadas HTTP a partir do Postgres (disponível no Supabase por padrão)
CREATE EXTENSION IF NOT EXISTS pg_net;

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. Fila de deleção (tabela de log + processamento assíncrono)
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.pending_storage_deletes (
  id         BIGSERIAL PRIMARY KEY,
  bucket     TEXT        NOT NULL,
  file_path  TEXT        NOT NULL,
  queued_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,           -- NULL = ainda pendente
  attempts   SMALLINT    NOT NULL DEFAULT 0,
  last_error TEXT,
  UNIQUE (bucket, file_path)
);

CREATE INDEX IF NOT EXISTS idx_psd_pending
  ON public.pending_storage_deletes (queued_at)
  WHERE deleted_at IS NULL AND attempts < 5;

-- Tabela interna: nenhum usuário autenticado acessa diretamente
ALTER TABLE public.pending_storage_deletes ENABLE ROW LEVEL SECURITY;
-- (sem policies = acesso apenas via SECURITY DEFINER e service_role)


-- ═══════════════════════════════════════════════════════════════════════════
-- 2. Função auxiliar: extrai o path relativo de uma URL pública do Storage
--    Entrada : https://ref.supabase.co/storage/v1/object/public/campaign-media/org/1234.jpg
--    Saída   : org/1234.jpg
--    Retorna NULL para URLs externas (Google CDN, WhatsApp, etc.)
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.storage_path_from_url(p_url TEXT, p_bucket TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_url IS NULL OR p_url = '' THEN NULL
    WHEN p_url NOT LIKE '%/' || p_bucket || '/%' THEN NULL
    ELSE regexp_replace(p_url, '^.*/' || p_bucket || '/', '')
  END;
$$;


-- ═══════════════════════════════════════════════════════════════════════════
-- 3. Função auxiliar: enfileira uma URL para deleção (idempotente)
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.enqueue_storage_delete(p_bucket TEXT, p_url TEXT)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE
  v_path TEXT;
BEGIN
  v_path := public.storage_path_from_url(p_url, p_bucket);
  IF v_path IS NULL OR v_path = '' THEN RETURN; END IF;

  INSERT INTO public.pending_storage_deletes (bucket, file_path)
  VALUES (p_bucket, v_path)
  ON CONFLICT (bucket, file_path) DO UPDATE
    SET queued_at  = NOW(),
        deleted_at = NULL,
        attempts   = 0,
        last_error = NULL;
END;
$$;


-- ═══════════════════════════════════════════════════════════════════════════
-- 4. Trigger em campaigns: DELETE e UPDATE de media_url
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.trg_fn_campaigns_media_cleanup()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Campanha excluída → apaga mídia
    PERFORM public.enqueue_storage_delete('campaign-media', OLD.media_url);

  ELSIF TG_OP = 'UPDATE' AND OLD.media_url IS DISTINCT FROM NEW.media_url THEN
    -- Mídia trocada por outra (ou removida) → apaga a anterior
    PERFORM public.enqueue_storage_delete('campaign-media', OLD.media_url);
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_campaigns_media_cleanup ON public.campaigns;
CREATE TRIGGER trg_campaigns_media_cleanup
  AFTER DELETE OR UPDATE OF media_url ON public.campaigns
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_campaigns_media_cleanup();


-- ═══════════════════════════════════════════════════════════════════════════
-- 5. Trigger em campaign_steps: DELETE e UPDATE de media_url
--    (sequências de campanha têm mídia por step)
--    Obs: quando campaigns é deletada em cascade, campaign_steps também
--    é deletado em cascade → o trigger abaixo dispara automaticamente.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.trg_fn_campaign_steps_media_cleanup()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.enqueue_storage_delete('campaign-media', OLD.media_url);

  ELSIF TG_OP = 'UPDATE' AND OLD.media_url IS DISTINCT FROM NEW.media_url THEN
    PERFORM public.enqueue_storage_delete('campaign-media', OLD.media_url);
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_campaign_steps_media_cleanup ON public.campaign_steps;
CREATE TRIGGER trg_campaign_steps_media_cleanup
  AFTER DELETE OR UPDATE OF media_url ON public.campaign_steps
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_campaign_steps_media_cleanup();


-- ═══════════════════════════════════════════════════════════════════════════
-- 6. Scan de órfãos: varre storage.objects e enfileira arquivos sem referência
--    (safety net semanal — cobre casos raros não capturados pelos triggers)
-- ═══════════════════════════════════════════════════════════════════════════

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
    -- Aguarda 2 h para não apagar uploads ainda em andamento
    AND o.created_at < NOW() - INTERVAL '2 hours'
    -- Sem campanha principal referenciando o arquivo
    AND NOT EXISTS (
      SELECT 1 FROM public.campaigns c
      WHERE c.media_url LIKE '%campaign-media/' || o.name
    )
    -- Sem step de sequência referenciando o arquivo
    AND NOT EXISTS (
      SELECT 1 FROM public.campaign_steps cs
      WHERE cs.media_url LIKE '%campaign-media/' || o.name
    )
  ON CONFLICT (bucket, file_path) DO NOTHING;

  GET DIAGNOSTICS v_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'orphans_enqueued', v_count,
    'scanned_at',       NOW()
  );
END;
$$;


-- ═══════════════════════════════════════════════════════════════════════════
-- 7. Processador da fila: chama a Storage REST API via pg_net (assíncrono)
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.process_storage_deletion_queue()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url     TEXT;
  v_key     TEXT;
  v_rec     RECORD;
  v_deleted INT := 0;
  v_failed  INT := 0;
BEGIN
  v_url := current_setting('app.supabase_url',    true);
  v_key := current_setting('app.service_role_key', true);

  IF v_url IS NULL OR v_url = '' THEN
    RETURN jsonb_build_object(
      'error', 'app.supabase_url não configurado. Execute no SQL Editor: '
               'ALTER DATABASE postgres SET app.supabase_url = ''https://SEU-REF.supabase.co''; '
               'ALTER DATABASE postgres SET app.service_role_key = ''eyJ...''; SELECT pg_reload_conf();'
    );
  END IF;

  FOR v_rec IN
    SELECT id, bucket, file_path
    FROM public.pending_storage_deletes
    WHERE deleted_at IS NULL AND attempts < 5
    ORDER BY queued_at
    LIMIT 100
  LOOP
    BEGIN
      -- Incrementa tentativas antes de tentar (garante que a linha não fique presa)
      UPDATE public.pending_storage_deletes
         SET attempts = attempts + 1
       WHERE id = v_rec.id;

      -- DELETE na Storage REST API (pg_net é assíncrono — fire-and-forget)
      -- Formato: DELETE /storage/v1/object/{bucket}/{path}
      PERFORM net.http_delete(
        url     := v_url || '/storage/v1/object/' || v_rec.bucket || '/' || v_rec.file_path,
        headers := jsonb_build_object('Authorization', 'Bearer ' || v_key)
      );

      UPDATE public.pending_storage_deletes
         SET deleted_at = NOW(), last_error = NULL
       WHERE id = v_rec.id;

      v_deleted := v_deleted + 1;

    EXCEPTION WHEN OTHERS THEN
      UPDATE public.pending_storage_deletes
         SET last_error = SQLERRM
       WHERE id = v_rec.id;
      v_failed := v_failed + 1;
    END;
  END LOOP;

  -- Higiene da própria fila: remove registros já processados com mais de 30 dias
  DELETE FROM public.pending_storage_deletes
   WHERE deleted_at < NOW() - INTERVAL '30 days';

  RETURN jsonb_build_object('processed', v_deleted, 'failed', v_failed, 'at', NOW());
END;
$$;


-- ═══════════════════════════════════════════════════════════════════════════
-- 8. Crons pg_cron
-- ═══════════════════════════════════════════════════════════════════════════

DO $$ BEGIN
  BEGIN PERFORM cron.unschedule('dizpara-storage-delete-queue'); EXCEPTION WHEN OTHERS THEN NULL; END;
  BEGIN PERFORM cron.unschedule('dizpara-storage-orphan-scan');  EXCEPTION WHEN OTHERS THEN NULL; END;
END $$;

-- Processa fila a cada hora (arquivos deletados/trocados chegam aqui em até 1 hora)
SELECT cron.schedule(
  'dizpara-storage-delete-queue',
  '0 * * * *',
  $$ SELECT public.process_storage_deletion_queue(); $$
);

-- Safety net: toda segunda-feira 04:00 UTC (01:00 BRT)
SELECT cron.schedule(
  'dizpara-storage-orphan-scan',
  '0 4 * * 1',
  $$ SELECT public.enqueue_orphan_campaign_media(); $$
);
