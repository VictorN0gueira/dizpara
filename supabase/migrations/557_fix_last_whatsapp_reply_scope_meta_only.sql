-- Achado real do dono testando ao vivo em producao (2026-10-02): o badge
-- "Respondeu no WhatsApp nas ultimas 24h" (Leads.tsx, KanbanCard.tsx via
-- KanbanColumn.tsx) aparecia pra um lead que so respondeu pelo numero
-- conectado na EVOLUTION -- mas a org tambem tem um numero na API oficial
-- da Meta conectado, e o conceito de "janela de 24h" so existe de verdade
-- pra Meta Cloud API (Evolution nao tem essa restricao, pode mandar texto
-- livre a qualquer hora). get_leads_last_whatsapp_reply (migration 290)
-- nunca filtrava por provider -- contava inbound de QUALQUER instancia
-- conectada da org, misturando os dois canais.
--
-- O caminho que realmente DECIDE se um envio Meta pode sair
-- (window-check.ts:isWithin24hWindow) ja filtra corretamente por
-- instance_id especifico -- nao ha risco de compliance/envio errado, so a
-- UI generica (badge/indicador) misturava os canais e confundia o dono
-- sobre QUEM realmente respondeu recentemente pra fins de Meta. O wizard
-- de campanhas ja tinha a versao certa (get_leads_last_whatsapp_reply_by_
-- instance, parametrizada por instancia) -- esta correcao so alinha a
-- versao org-wide usada pelos outros 2 pontos (Leads, Pipeline) ao mesmo
-- padrao, restringindo a provider='meta_official' (nunca Evolution, que
-- nao tem janela nenhuma pra respeitar).
CREATE OR REPLACE FUNCTION public.get_leads_last_whatsapp_reply(p_lead_ids uuid[])
 RETURNS TABLE(lead_id uuid, last_reply_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT wm.lead_id, max(wm.sent_at) AS last_reply_at
  FROM public.whatsapp_messages wm
  JOIN public.whatsapp_instances wi ON wi.id = wm.instance_id
  WHERE wm.org_id = public.my_org_id()
    AND wm.direction = 'inbound'
    AND wm.lead_id = ANY(p_lead_ids)
    AND wi.provider = 'meta_official'
  GROUP BY wm.lead_id;
$function$;
