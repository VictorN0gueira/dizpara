# Visibilidade do cooldown anti-ban (lead_instance_contacted)

## Contexto

O sistema já impede que um lead receba mais de uma mensagem por dia calendário da mesma instância de WhatsApp, mesmo vindo de campanhas diferentes — regra anti-ban implementada em `lead_instance_contacted` (migration 206), que reduz o volume de "contatos novos" por lead por dia (um sinal que pesa no risco de banimento do número).

**Essa regra não é nova e não é específica das mensagens interativas** — ela existe pra qualquer envio de WhatsApp (campanha simples, sequência, marketing). Ficou mais visível durante o ciclo de teste das mensagens interativas porque várias campanhas de teste foram disparadas pro mesmo lead no mesmo dia.

O problema real, confirmado nesta sessão: quando um recipient é bloqueado por essa regra, ele vira `status = 'pulado'` em `campaign_recipients`, mas:
- **Não aparece no card de erros da campanha** — a RPC `campaign_error_breakdown` ([265_campaign_error_breakdown_rpc.sql:20](supabase/migrations/265_campaign_error_breakdown_rpc.sql#L20)) filtra só `status = 'falhou'`, nunca `'pulado'`.
- Só é visível linha-por-linha na tabela de destinatários da campanha (`recipientStatusConfig.pulado`, [campaignStatusMeta.tsx:25](src/lib/campaignStatusMeta.tsx#L25)) — exige abrir a campanha e rolar a tabela.
- O toast de disparo (`"Campanha disparada!"`, [CampaignDetail.tsx:377](src/pages/CampaignDetail.tsx#L377)) nunca menciona quantos foram pulados.
- Não existe nenhum aviso proativo ao montar a campanha, antes de disparar.

**Decisão travada com o usuário:** manter a regra como está (é anti-ban, existe por um motivo real). O escopo desta feature é só **visibilidade** — o sistema tem que avisar claramente, em vários pontos, sem nunca deixar o usuário adivinhando por que uma mensagem não chegou.

## Descoberta que simplifica a implementação

Ao investigar os 4 modos de seleção de destinatários do composer (`recipientMode`: `leads` | `smart_list` | `groups` | `whatsapp_groups`), confirmei que os três primeiros **convergem pro mesmo estado `selectedLeads: Set<string>`**:
- `leads`: seleção manual escreve direto em `selectedLeads`.
- `smart_list`: ao escolher a lista, `resolveSmartList()` resolve os filtros e chama `setSelectedLeads(new Set(filtered))` ([CampaignCreateModal.tsx:2745-2754](src/components/features/campaigns/CampaignCreateModal.tsx#L2745-L2754)).
- `groups`: `toggleGroup()` também sincroniza `selectedLeads` a partir dos membros do grupo ([CampaignCreateModal.tsx:735-760](src/components/features/campaigns/CampaignCreateModal.tsx#L735-L760)).
- `whatsapp_groups`: fica de fora — grupo nunca é lead, essa regra não se aplica a grupos (`recipient_type='wa_group'`, `lead_id=NULL`).

Ou seja: **um único ponto de leitura (`selectedLeads`, quando `recipientMode !== 'whatsapp_groups'`) já cobre os 3 modos**, sem precisar de lógica por modo.

## Arquitetura

### 1. RPC `get_leads_contacted_today`

`lead_instance_contacted` tem RLS `authenticated_deny` — o frontend não pode ler direto. Nova função SECURITY DEFINER, seguindo o padrão de `claim_campaign_recipients` (mesma migration 206):

```sql
CREATE OR REPLACE FUNCTION public.get_leads_contacted_today(
  p_lead_ids uuid[],
  p_instance_id uuid
)
RETURNS TABLE(lead_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Isolamento de org: a instância tem que pertencer à org do usuário.
  IF NOT EXISTS (
    SELECT 1 FROM public.whatsapp_instances
    WHERE id = p_instance_id AND org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Instância não encontrada ou sem permissão';
  END IF;

  RETURN QUERY
  SELECT lic.lead_id
  FROM public.lead_instance_contacted lic
  WHERE lic.instance_id = p_instance_id
    AND lic.contact_date = CURRENT_DATE
    AND lic.lead_id = ANY(p_lead_ids);
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_leads_contacted_today(uuid[], uuid) TO authenticated;
```

Índice `idx_lic_instance_date (instance_id, contact_date)` já existe (migration 206) — a query casa com ele.

### 2. Composer: aviso antes de disparar

Novo hook `useLeadsContactedToday(leadIds: string[], instanceId: string | null)` em `src/lib/`, usado dentro de `CampaignCreateModal.tsx`:
- `enabled: recipientMode !== 'whatsapp_groups' && !!instanceId && leadIds.length > 0`
- Roda via `useQuery` com `queryKey: ['leads-contacted-today', instanceId, leadIds]`, debounce de 400ms na entrada (a seleção pode mudar rápido enquanto o usuário clica) — usar o `selectedLeads` já existente, sem novo estado de seleção.
- Chama `supabase.rpc('get_leads_contacted_today', { p_lead_ids: [...leadIds], p_instance_id: instanceId })`.

Banner visual (não um texto discreto — o usuário pediu clareza), posicionado logo abaixo do contador de destinatários selecionados, no mesmo estilo de alerta usado pelo banner de aquecimento ([CampaignCreateModal.tsx](src/components/features/campaigns/CampaignCreateModal.tsx), banner `amber`/`AlertTriangle` já usado no gate de interativa):

> ⚠️ **3 de 10 leads selecionados já foram contatados hoje via "teste"**
> Serão pulados automaticamente se você disparar agora. Ficam disponíveis novamente a partir de amanhã.

Só aparece quando a lista de contatados-hoje não é vazia. Em multi-instância (sem uma única instância resolvida), o aviso não aparece aqui — cobre-se pelos itens 3 e 4.

### 3. Resultado do disparo: toast diferenciado

`send-whatsapp/index.ts` já tem contagem de `skipIds`/`skipIdsLegacy` em ambos os loops (multi-instância e legado) mas só usa isso pra marcar `status='pulado'` — nunca soma num total devolvido na resposta principal. Hoje só um caminho de early-return isolado (`{ sent: 0, deduped: (recipients ?? []).length }`, [index.ts:1618](supabase/functions/send-whatsapp/index.ts#L1618)) tem esse campo, e nem é o caminho comum.

Mudança: acumular `totalDedupedMulti`/`totalDedupedLegacy` (mesmo padrão de `totalSentMulti`) e incluir no JSON de retorno de **todos** os caminhos de sucesso:
- Multi-instância: `{ sent: totalSentMulti, deduped: totalDedupedMulti, multi_instance: true }`
- Legado: `{ sent, failed, deduped: totalDeduped, remaining: pendingCount ?? 0 }`

`CampaignDetail.tsx`, na `dispatchMutation`, lê esse campo da resposta:
- `deduped === 0` → toast de sucesso padrão, igual hoje.
- `deduped > 0` → toast tipo `warning` (não o verde padrão): *"Campanha disparada — mas N leads já tinham sido contatados hoje e foram pulados. Veja detalhes na campanha."*

Ressalva explícita (documentar no código): campanhas grandes processam em lotes — esse número reflete só o que o próprio disparo processou nesse ciclo, não necessariamente o total final. O card da campanha (item 4) é a fonte de verdade completa, sempre atualizada.

### 4. Card na tela da campanha

Novo card em `CampaignDetail.tsx`, mesmo padrão visual dos cards de métricas já existentes (grid de cards, ver o card de cliques em botão da Fase 8). Só renderiza quando há pelo menos 1 recipient com `status='pulado'` nesta campanha:

> ⏸️ **3 pulados por cooldown** — já contatados hoje por outra campanha
> [expandir] → lista: nome do lead · "via campanha X" (se descobrível) · "disponível a partir de amanhã"

Dado já existe em `recipients` (a query já carregada na página, `campaign_recipients` com `status`/`error_kind='deduped_today'`/`error_msg`) — não precisa de nova query, só um filtro e um componente de exibição. "Disponível a partir de amanhã" é texto fixo (a regra é por dia-calendário, não por 24h corridas — nunca mostrar contagem regressiva de horas/minutos, seria impreciso).

## Fora de escopo (YAGNI, não pedido)

- Mudar a regra de 1 contato/dia em si (decisão travada: só visibilidade).
- Aviso na tela de Leads (perfil do lead) sobre contato hoje — não foi pedido.
- Resolver "via qual campanha" com 100% de certeza quando há múltiplas campanhas no mesmo dia — se não for trivial de buscar, o card mostra só "já contatado hoje", sem apontar a campanha de origem.

## Testes

- RPC: `deno`/pgTAP não se aplica (é SQL puro) — testar via chamada real após deploy, como já foi feito nesta sessão para as demais RPCs.
- Hook `useLeadsContactedToday`: teste unitário (vitest) mockando o RPC, cobrindo `enabled=false` quando `instanceId` é null ou modo é `whatsapp_groups`.
- `send-whatsapp`: estender `deno test` do arquivo (não há suite dedicada hoje pro handler principal — os testes cobrem os módulos `_shared/*`; a contagem de deduped fica coberta por teste do trecho isolável se possível, senão validação manual pós-deploy, como o resto do handler).
- Toast e card: sem suite de testes de componente hoje neste arquivo — validação manual (visual) pós-deploy, igual ao padrão já usado nas fases anteriores desta feature.
