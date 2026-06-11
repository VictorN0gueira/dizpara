# Anti-Ban: Validação de Contatos + Health Score de Instâncias

**Data:** 2026-06-11

## Objetivo

Reduzir banimentos de WhatsApp por dois vetores complementares:
1. **Validação de contatos** — Detectar números inválidos/inativos antes do envio, evitando erros de entrega que sinalizam spam para a Meta
2. **Health Score por instância** — Monitorar sinais de degradação em tempo real e alertar o usuário antes que o ban aconteça

Ambas as features são **completamente aditivas** — não modificam nenhum caminho crítico existente (trigger-processor, whatsapp-webhook, qualificador de IA).

---

## Contexto

### Sistema existente
- **Warmup:** 10 dias progressivos (15→1000 msgs/dia), calculado por `connected_at`
- **Delays anti-ban:** lento/médio/rápido com jitter ±15–33%
- **Circuit breaker:** 5 falhas consecutivas pausam a campanha
- **Rate limit:** pause automático por 30min quando limitado pela Evolution API
- **Horário comercial:** envios apenas 08:00–20:00 BRT
- **Shared daily cap:** soma de `sent_today` de todas as campanhas na instância

### Gap identificado
- Números inválidos (não existem no WhatsApp) causam erros de entrega que sinalizam spam
- Não há visibilidade do "estado de saúde" da instância — usuário só descobre o ban quando acontece
- Leads do Google Maps são majoritariamente frios — alto risco de número inválido

---

## Feature A — Validação de Contatos WhatsApp

### Comportamento

**Pré-envio (proativo):**
Na `CampaignCreateModal`, após selecionar destinatários, novo card "Saúde dos contatos" exibe:
- ✅ X válidos
- ❌ Y inválidos
- ⚪ Z não verificados
- Botão "Verificar agora" → chama edge function em background
- Resultado é cacheado por 30 dias no lead

**Durante envio (guard passivo):**
Em `send-whatsapp`, antes de chamar a Evolution API, checar:
- Se `lead.whatsapp_valid === false` e `whatsapp_validated_at` < 30 dias → pular
- Marcar recipient como `falhou` com `error_kind = 'invalid_number'`
- Não altera o fluxo normal para leads válidos ou não-verificados

### Edge function `validate-whatsapp-numbers`

**Endpoint:** `POST /functions/v1/validate-whatsapp-numbers`

**Input:**
```typescript
{
  instance_id: string  // UUID da instância conectada
  lead_ids: string[]   // máx 100 por chamada
}
```

**Processamento:**
1. Autenticar via JWT — extrair `org_id` do perfil
2. Verificar que `instance_id` pertence à org (IDOR guard)
3. Verificar que todos `lead_ids` pertencem à org
4. Buscar `leads.phone` e normalizar (mesmo algoritmo do send-whatsapp)
5. Chamar Evolution API: `POST /chat/whatsappNumbers/{instanceName}`
   - Body: `{ "numbers": ["551198765...", ...] }`
   - Response: `[{ "exists": boolean, "jid": "...", "numberExists": boolean }]`
6. Atualizar `leads` com `whatsapp_valid` e `whatsapp_validated_at`
7. Retornar `{ checked: N, valid: N, invalid: N, error?: string }`

**Graceful degradation:** Se Evolution API retornar erro ou endpoint não existir → retornar `{ checked: 0, valid: 0, invalid: 0, error: "validation_unavailable" }`. Nunca bloquear o fluxo.

**Rate:** Máx 100 números por chamada. Frontend fatia em batches se necessário.

### Migration 176

```sql
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS whatsapp_valid boolean,
  ADD COLUMN IF NOT EXISTS whatsapp_validated_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_leads_whatsapp_validation
  ON public.leads (org_id, whatsapp_valid, whatsapp_validated_at)
  WHERE whatsapp_valid IS NOT NULL;
```

Colunas nullable — zero breaking change para código existente.

### Componente `CampaignContactHealth`

Props:
```typescript
{
  leadIds: string[]
  instanceId: string | null
  orgId: string
}
```

Exibe: sumário de validação + botão "Verificar". Ao clicar, faz fetch para edge function e atualiza contadores via query.

Integrado em `CampaignCreateModal` apenas para campanhas WhatsApp. Para email, não aparece.

---

## Feature B — Health Score por Instância

### Fórmula do Score (0–100)

```
score = 100

# Warmup dias 1-3 sensíveis
if warmup_day <= 3:
  util = daily_sent / warmup_max_per_day
  if util > 0.8: score -= 20
  elif util > 0.5: score -= 10

# Utilização geral
util = daily_sent / effective_max
if util > 0.9: score -= 20
elif util > 0.7: score -= 10

# Falhas consecutivas (pior campanha da instância)
score -= min(max_consecutive_failures * 8, 40)

# Campanha em estado de erro (circuit-breaker disparado)
if has_error_campaign: score -= 40

# Status da instância
if status != 'connected': return 0

score = max(0, min(100, score))
```

### RPC `get_instance_health`

**Signature:**
```sql
CREATE OR REPLACE FUNCTION public.get_instance_health(
  p_instance_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
```

**Retorna:**
```json
{
  "score": 85,
  "status": "connected",
  "warmup_day": 4,
  "daily_sent": 45,
  "daily_max": 80,
  "max_consecutive_failures": 0,
  "has_error_campaign": false,
  "utilization_pct": 56.25
}
```

**Segurança:** Valida que `p_instance_id` pertence à org do `auth.uid()`. Retorna NULL se não encontrar.

### Componente `InstanceHealthBadge`

Props:
```typescript
{
  instanceId: string
  className?: string
}
```

Exibe:
- Ícone + score + label: 🟢 Saudável (80+) | 🟡 Atenção (50-79) | 🔴 Em risco (<50)
- Tooltip com detalhes: dia de warmup, X/Y enviadas hoje, N falhas consecutivas
- Loading skeleton enquanto busca
- Se score = 0 (desconectado): não exibe (status já visível)

### Integração em `Connections.tsx`

- Query `['instance-health', instanceId]` por instância conectada com `staleTime: 60_000`
- `InstanceHealthBadge` exibida ao lado do número de telefone
- Banner de alerta no topo da seção WhatsApp se qualquer instância tiver score < 50:
  > ⚠️ "Uma instância está com sinais de risco de banimento. Verifique abaixo."

---

## Arquivos Criados/Modificados

| Arquivo | Tipo | Mudança |
|---------|------|---------|
| `supabase/migrations/176_lead_whatsapp_validation.sql` | CREATE | +2 colunas nullable em leads |
| `supabase/migrations/177_instance_health_rpc.sql` | CREATE | Nova RPC read-only |
| `supabase/functions/validate-whatsapp-numbers/index.ts` | CREATE | Nova edge function |
| `supabase/functions/validate-whatsapp-numbers/config.toml` | CREATE | verify_jwt=true |
| `supabase/functions/send-whatsapp/index.ts` | MODIFY | +3 linhas guard antes do envio |
| `src/components/features/campaigns/CampaignContactHealth.tsx` | CREATE | Novo componente |
| `src/components/features/campaigns/CampaignCreateModal.tsx` | MODIFY | +CampaignContactHealth para WhatsApp |
| `src/components/features/connections/InstanceHealthBadge.tsx` | CREATE | Novo componente |
| `src/pages/Connections.tsx` | MODIFY | +query health + badge + banner alerta |

---

## O que NÃO é tocado

- `supabase/functions/trigger-processor/` — qualificador de IA intacto
- `supabase/functions/whatsapp-webhook/` — webhook intacto
- Toda a lógica de warmup existente — apenas consumida pelo health score
- Tabela `campaigns` — sem novas colunas
- Tabela `whatsapp_instances` — sem novas colunas

---

## Segurança

- `validate-whatsapp-numbers`: `verify_jwt=true`, IDOR guard em `instance_id` e `lead_ids`
- `get_instance_health`: SECURITY DEFINER, org ownership verificada via `auth.uid()`
- Nenhuma credencial exposta no frontend
- Evolution API key nunca chega ao cliente

---

## Critérios de Aceitação

1. Clicar "Verificar agora" na modal de campanha WhatsApp mostra contadores válidos/inválidos/não-verificados
2. Lead com `whatsapp_valid=false` é pulado no envio e aparece como `falhou` com `error_kind='invalid_number'`
3. Se Evolution API não suportar `/chat/whatsappNumbers`, o botão exibe "Validação indisponível" e não bloqueia criação/envio
4. Cada instância conectada em Connections exibe badge de saúde com score correto
5. Banner de alerta aparece quando score < 50 e some quando todas as instâncias estão ≥ 50
6. `npx tsc -b --noEmit` sem erros
7. Nenhuma mudança de comportamento no qualificador, webhook, ou campanhas existentes
