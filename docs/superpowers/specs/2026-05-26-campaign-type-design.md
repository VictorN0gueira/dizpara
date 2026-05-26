# Campaign Type (Prospecção vs Marketing) — Design Spec

**Data:** 2026-05-26  
**Status:** Aprovado pelo usuário

---

## Problema

O DizPara permite campanhas de dois perfis distintos:

- **Prospecção** — leads frios capturados do Google Maps; o objetivo é converter. Faz sentido mover o lead no Kanban, disparar automações e qualificar com IA.
- **Marketing / Broadcast** — base existente recebendo promoções, sazonais (Natal, Black Friday etc.). O lead já foi trabalhado; não deve ser re-qualificado nem movido no Kanban toda vez que responder "Obrigado!".

Hoje **todas** as campanhas disparam automações ao receber resposta, causando ruído no Kanban e consumo desnecessário de créditos de IA para campanhas que não são de prospecção.

---

## Decisão de Design

Adicionar `campaign_type` na tabela `campaigns` com dois valores:

| Valor | Comportamento |
|---|---|
| `prospecting` | Comportamento atual — automações disparam, Kanban se move, IA qualifica |
| `marketing` | Só envia e rastreia entrega/abertura — nenhuma automação dispara ao receber resposta |

**Padrão:** `prospecting` — todas as campanhas existentes continuam funcionando sem alteração.

**Regra de resolução (webhook):** quando uma resposta inbound chega, o webhook busca a campanha mais recente enviada para aquele lead naquela instância WhatsApp. Se for `marketing`, bloqueia o trigger-processor. Se for `prospecting` ou nenhuma campanha for encontrada, comportamento normal.

---

## Banco de Dados

### Migration

```sql
-- supabase/migrations/XXX_campaign_type.sql
ALTER TABLE campaigns
  ADD COLUMN campaign_type text NOT NULL DEFAULT 'prospecting'
  CHECK (campaign_type IN ('prospecting', 'marketing'));

COMMENT ON COLUMN campaigns.campaign_type IS
  'prospecting = dispara automações e Kanban; marketing = só envia, sem automações';
```

Nenhuma migration de dados necessária — o DEFAULT cobre todas as campanhas existentes.

---

## UI — CampaignCreateModal

**Localização:** Passo 1 (Canal), logo abaixo do campo Nome da campanha.

**Componente:** dois botões toggle (estilo segmented control), não um dropdown:

```
Objetivo da campanha
┌──────────────────────┐  ┌──────────────────────────────┐
│  ● Prospecção        │  │  ○ Marketing / Broadcast     │
│  Qualifica leads e   │  │  Só envia. Sem automações.   │
│  move no Kanban      │  │  Ideal para promoções.       │
└──────────────────────┘  └──────────────────────────────┘
```

- Padrão selecionado: **Prospecção**
- O valor é enviado no `INSERT`/`UPDATE` da campanha como `campaign_type`
- Disponível para ambos os canais (WhatsApp e E-mail)

---

## Backend — whatsapp-webhook

**Arquivo:** `supabase/functions/whatsapp-webhook/index.ts`

Após encontrar o `leadId` e antes de chamar o `trigger-processor`, inserir a checagem:

```typescript
// Verifica se a última campanha enviada para este lead nesta instância
// é do tipo 'marketing' — se sim, não dispara automações.
const { data: lastRecipient } = await supabase
  .from('campaign_recipients')
  .select('campaign_id, campaigns!inner(campaign_type, whatsapp_instance_id)')
  .eq('lead_id', leadId)
  .eq('campaigns.whatsapp_instance_id', instanceId)
  .in('status', ['enviado', 'abriu', 'clicou'])
  .order('sent_at', { ascending: false })
  .limit(1)
  .maybeSingle()

const isMarketingCampaign =
  (lastRecipient as any)?.campaigns?.campaign_type === 'marketing'

if (isMarketingCampaign) {
  console.log(
    `[whatsapp-webhook] campanha marketing — automações bloqueadas lead=${leadId} instance=${instanceId}`
  )
  continue // mensagem já salva no histórico acima, só pula o trigger-processor
}
```

**Comportamento quando nenhuma campanha é encontrada:** dispara normalmente (backward-safe para mensagens recebidas fora de campanhas).

---

## Cobertura de E-mail

O campo `campaign_type` é adicionado à tabela `campaigns` para ambos os canais. Campanhas de e-mail do tipo `marketing` têm o campo gravado no banco. A lógica de bloqueio de automações hoje só existe no `whatsapp-webhook` (único vetor de resposta inbound), mas quando/se respostas de e-mail forem implementadas, o campo já estará disponível sem nova migration.

---

## Edge Cases

| Cenário | Comportamento |
|---|---|
| Lead nunca recebeu campanha, manda mensagem | Sem campanha encontrada → automações disparam normalmente |
| Lead recebeu Marketing ontem, Prospecção hoje | Última campanha = Prospecção → automações disparam ✓ |
| Lead recebeu Prospecção ontem, Marketing hoje | Última campanha = Marketing → automações bloqueadas ✓ |
| Lead recebeu campanha de e-mail (não WhatsApp) | Query filtra por `whatsapp_instance_id` → sem match → automações disparam normalmente ✓ |
| Campanha existente (sem campaign_type) | DEFAULT `prospecting` → comportamento atual ✓ |

---

## Arquivos a Modificar

| Arquivo | Mudança |
|---|---|
| `supabase/migrations/XXX_campaign_type.sql` | Criar — ALTER TABLE campaigns ADD COLUMN |
| `supabase/functions/whatsapp-webhook/index.ts` | Adicionar checagem de campaign_type antes do trigger-processor |
| `src/components/features/campaigns/CampaignCreateModal.tsx` | Adicionar selector Prospecção/Marketing no Passo 1 |
| `src/types/database.ts` | Adicionar `campaign_type` ao tipo `Campaign` |

---

## O Que Não Muda

- Tabela `leads` — nenhuma coluna nova
- `trigger-processor` — nenhuma mudança
- `campaign_recipients` — nenhuma mudança
- Campanhas existentes — todas viram `prospecting` automaticamente via DEFAULT
