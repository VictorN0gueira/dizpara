-- Ultimate Code Review — Fase 26.1 (ALTO).
--
-- total_recipients é definido explicitamente na CRIAÇÃO da campanha
-- (CampaignCreateModal.tsx: total_recipients = leads selecionados + grupos
-- selecionados, no momento do INSERT em campaigns). Mas os únicos ajustes
-- posteriores são de DECREMENTO (migration 067/383, trigger BEFORE DELETE
-- em campaign_recipients) — nunca existiu o equivalente de INCREMENTO.
--
-- Duas rotas inserem recipients numa campanha JÁ CRIADA sem tocar o
-- contador: Radar.tsx (achado 26.1, "aceitar e enviar" enfileira leads
-- aceitos numa campanha existente) e advance-sequence (novos leads
-- elegíveis entrando num step já em andamento). Resultado real: campanha
-- criada com 50 e 200 aceitos do Radar depois mostra progressPct=500%,
-- "pending=0" (ETA some da UI), e todas as taxas de entrega que dividem
-- por total_recipients ficam erradas.
--
-- RPC atômica (UPDATE ... SET total_recipients = total_recipients + delta
-- no mesmo statement — sem race de leitura-escrita) chamada pelos dois
-- call-sites DEPOIS de confirmar quantas linhas foram REALMENTE inseridas
-- (upsert+ignoreDuplicates+select, não o tamanho do array tentado — um
-- 23505/conflito não deve inflar o contador).

CREATE OR REPLACE FUNCTION public.increment_campaign_total_recipients(
  p_campaign_id uuid,
  p_org_id      uuid,
  p_delta       int
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_delta IS NULL OR p_delta <= 0 THEN
    RETURN;
  END IF;

  -- Chamador authenticated só pode tocar campanhas do PRÓPRIO org — sem
  -- este check, p_org_id explícito (SECURITY DEFINER) permitiria inflar o
  -- contador de qualquer campanha de qualquer org. service_role (chamado
  -- só por advance-sequence, sem sessão de usuário) pula o check.
  IF current_setting('role', true) <> 'service_role' AND p_org_id <> public.my_org_id() THEN
    RETURN;
  END IF;

  UPDATE public.campaigns
     SET total_recipients = total_recipients + p_delta
   WHERE id = p_campaign_id AND org_id = p_org_id;
END;
$$;

REVOKE ALL ON FUNCTION public.increment_campaign_total_recipients(uuid, uuid, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.increment_campaign_total_recipients(uuid, uuid, int) TO authenticated, service_role;
