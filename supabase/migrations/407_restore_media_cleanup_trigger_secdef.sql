-- Achado descoberto durante a verificação ao vivo do 16.1 (Ultimate Code
-- Review): a migration 208 (FIX 8) deu SECURITY DEFINER + SET search_path
-- a trg_fn_campaigns_media_cleanup/trg_fn_campaign_steps_media_cleanup,
-- porque sem isso as funções rodam com o privilégio de quem disparou o
-- trigger (authenticated) — que não tem EXECUTE em enqueue_storage_delete
-- desde a própria 208 (revogado de propósito, é service_role-only).
--
-- A migration 307 (mensagens interativas) fez CREATE OR REPLACE nas MESMAS
-- duas funções pra adicionar limpeza de imagens de carrossel/interativa —
-- e reintroduziu exatamente a regressão que a 208 tinha corrigido: o corpo
-- novo não tem SECURITY DEFINER nem SET search_path.
--
-- Resultado real, confirmado ao vivo: DELETE em campaign_steps (usado por
-- QUALQUER edição de campanha em sequência que reescreve os passos) e
-- DELETE/UPDATE de media_url em campaigns retornam 403 "permission denied
-- for function enqueue_storage_delete" pra qualquer usuário autenticado —
-- quebra editar sequências, excluir campanhas com mídia, e trocar/remover
-- mídia ou mensagem interativa.
--
-- Fix: reaplica SECURITY DEFINER + SET search_path sobre o corpo ATUAL
-- (com a lógica de imagens de interativa da 307), não sobre o corpo antigo
-- da 208.

CREATE OR REPLACE FUNCTION public.trg_fn_campaigns_media_cleanup()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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

CREATE OR REPLACE FUNCTION public.trg_fn_campaign_steps_media_cleanup()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
