# Observabilidade de Campanhas — Fase 1: Infraestrutura do Log de Eventos — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Criar a base de dados e o helper compartilhado para um log de eventos cronológico de campanhas (`campaign_events`), sem ainda instrumentar nenhum backend de envio — essa é a fundação sobre a qual as Fases 2-4 do projeto de Observabilidade de Campanhas serão construídas.

**Architecture:** Uma tabela nova `campaign_events` (RLS org-scoped, só leitura para `authenticated`, escrita só via `service_role`/RPCs `SECURITY DEFINER`), uma RPC `campaign_error_breakdown` que substitui a agregação client-side capada em 3000 linhas hoje usada em `CampaignDetail.tsx`, e um helper Deno `_shared/campaign-events.ts` que qualquer Edge Function poderá chamar ao lado de cada `notifications.insert()` já existente.

**Tech Stack:** PostgreSQL (migrations SQL), Deno (Edge Functions), TypeScript.

## Global Constraints

- Nunca disparar campanha real para leads reais para testar qualquer coisa — usar sempre dados de teste inseridos/removidos via SSH+psql (mesma convenção já usada nesta sessão), nunca leads reais.
- Deploy de migrations e Edge Functions no self-hosted é 100% manual via SSH — sem CLI/pipeline. Qualquer deploy real precisa de confirmação explícita do usuário antes de executar.
- `org_id` em `campaign_events` é denormalizado na própria linha (não um join até `campaigns.org_id`) — mesma decisão já tomada na spec, para evitar join a cada leitura da timeline.
- `event_type` é `text` livre, sem `CHECK` fechado (mesma convenção do projeto para `pause_reason`/`status`) — permite adicionar tipos novos sem migration futura.
- RLS de `campaign_events`: SELECT para `authenticated` via `org_id = public.my_org_id()` direto (não precisa do padrão de join usado em `campaign_recipients`, porque aqui `org_id` já está na própria linha).

---

### Task 1: Migration — tabela `campaign_events`

**Files:**
- Create: `supabase/migrations/264_campaign_events.sql`

**Interfaces:**
- Produces: tabela `public.campaign_events` com colunas `id uuid`, `campaign_id uuid`, `org_id uuid`, `step_id uuid | null`, `event_type text`, `severity text`, `message text | null`, `metadata jsonb`, `created_at timestamptz`. Usada pelas Tasks 2, 3 e pela Fase 4 (frontend).

- [ ] **Step 1: Escrever a migration**

```sql
-- Tabela de log cronológico de eventos de campanha — histórico persistido
-- (pausas, retomadas, lotes enviados, disparos de circuit breaker/sentinela)
-- que hoje só existe como notificação transiente (sino) ou não existe.
-- org_id denormalizado na própria linha (evita join a cada leitura da timeline).

CREATE TABLE public.campaign_events (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  campaign_id  uuid        NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  org_id       uuid        NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  step_id      uuid        REFERENCES public.campaign_steps(id) ON DELETE SET NULL,
  event_type   text        NOT NULL,
  severity     text        NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'error', 'success')),
  message      text,
  metadata     jsonb       NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_campaign_events_campaign_created ON public.campaign_events (campaign_id, created_at DESC);
CREATE INDEX idx_campaign_events_org_created ON public.campaign_events (org_id, created_at DESC);
CREATE INDEX idx_campaign_events_campaign_type ON public.campaign_events (campaign_id, event_type);

ALTER TABLE public.campaign_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "campaign_events_select" ON public.campaign_events
  FOR SELECT
  TO authenticated
  USING (org_id = public.my_org_id());

-- Sem policy de INSERT/UPDATE/DELETE: só service_role (Edge Functions, RPCs
-- SECURITY DEFINER) escreve. authenticated nunca grava evento diretamente.

REVOKE ALL ON public.campaign_events FROM PUBLIC;
GRANT SELECT ON public.campaign_events TO authenticated;
```

- [ ] **Step 2: Verificar sintaxe localmente**

Este projeto não roda migrations locais (self-hosted, deploy manual via SSH — ver Task 5). Antes do deploy, revisar visualmente que:
- Toda referência (`campaigns`, `organizations`, `campaign_steps`, `my_org_id()`) existe no schema atual (confirmado via grep nesta sessão: `my_org_id()` definida em `017_security_fixes.sql`; `campaign_steps`/`campaigns`/`organizations` são tabelas já usadas por dezenas de migrations anteriores).
- Não há ponto-e-vírgula faltando nem parênteses desbalanceados (ler o arquivo de volta com a ferramenta Read antes de seguir pra Task 2).

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/264_campaign_events.sql
git commit -m "feat(observability): tabela campaign_events (log cronologico de eventos)"
```

---

### Task 2: Migration — RPC `campaign_error_breakdown`

**Files:**
- Create: `supabase/migrations/265_campaign_error_breakdown_rpc.sql`

**Interfaces:**
- Consumes: nada de tasks anteriores (independe de `campaign_events`, lê de `campaign_recipients.error_kind`, coluna já existente desde a migration `029_recipient_error_kind.sql`).
- Produces: RPC `public.campaign_error_breakdown(p_campaign_id uuid) RETURNS TABLE(error_kind text, count bigint)`. Consumida pela Fase 4 (gráfico de erros e filtro por tipo).

- [ ] **Step 1: Escrever a migration**

Mesmo estilo de `107_campaign_stats_rpc.sql` (`LANGUAGE sql STABLE SECURITY DEFINER`), mas retornando linhas agrupadas em vez de um único `jsonb` agregado, e org-scoped via join explícito (porque `campaign_recipients` não tem `org_id` direto — mesmo padrão de `184_campaign_recipients_delete_rls.sql`):

```sql
-- RPC: campaign_error_breakdown — GROUP BY error_kind real no banco, sem o
-- limite de 3000 linhas client-side que CampaignDetail.tsx usa hoje (a
-- agregação atual roda sobre o array já carregado no navegador e subestima
-- a taxa em campanhas grandes).

CREATE OR REPLACE FUNCTION public.campaign_error_breakdown(p_campaign_id uuid)
RETURNS TABLE(error_kind text, count bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    COALESCE(cr.error_kind, 'unknown') AS error_kind,
    COUNT(*) AS count
  FROM public.campaign_recipients cr
  JOIN public.campaigns c ON c.id = cr.campaign_id
  WHERE cr.campaign_id = p_campaign_id
    AND c.org_id = public.my_org_id()
    AND cr.status = 'falhou'
  GROUP BY COALESCE(cr.error_kind, 'unknown')
  ORDER BY count DESC;
$$;

REVOKE ALL ON FUNCTION public.campaign_error_breakdown(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campaign_error_breakdown(uuid) TO authenticated;
```

- [ ] **Step 2: Revisar contra o schema real**

Confirmar via Read que `campaign_recipients` tem de fato as colunas `error_kind` e `status` com o valor `'falhou'` usado em outros lugares do código (já confirmado nesta sessão: `CampaignDetail.tsx:564-570` usa a mesma condição `status === 'falhou'` para a agregação client-side que esta RPC substitui).

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/265_campaign_error_breakdown_rpc.sql
git commit -m "feat(observability): RPC campaign_error_breakdown (agregacao real de erros por tipo)"
```

---

### Task 3: Helper compartilhado `_shared/campaign-events.ts`

**Files:**
- Create: `supabase/functions/_shared/campaign-events.ts`
- Test: `supabase/functions/_shared/campaign-events.test.ts`

**Interfaces:**
- Consumes: tabela `campaign_events` (Task 1).
- Produces: `logCampaignEvent(supabase, params): Promise<void>` e `logBatchSent(supabase, params): Promise<void>`, exportadas para uso nas Fases 2-3 (instrumentação dos backends). Assinaturas exatas:

```typescript
export interface LogCampaignEventParams {
  campaignId: string
  orgId: string
  eventType: string
  severity?: 'info' | 'warning' | 'error' | 'success'
  message?: string
  stepId?: string
  metadata?: Record<string, unknown>
}

export interface LogBatchSentParams {
  campaignId: string
  orgId: string
  sent: number
  failed: number
  durationMs: number
}

export async function logCampaignEvent(supabase: any, params: LogCampaignEventParams): Promise<void>
export async function logBatchSent(supabase: any, params: LogBatchSentParams): Promise<void>
```

- [ ] **Step 1: Escrever o teste (falha esperada — módulo não existe ainda)**

```typescript
// supabase/functions/_shared/campaign-events.test.ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { logCampaignEvent, logBatchSent } from './campaign-events.ts'

function makeFakeSupabase(insertResult: { error: Error | null }) {
  const calls: unknown[] = []
  return {
    calls,
    from(table: string) {
      return {
        insert(payload: unknown) {
          calls.push({ table, payload })
          return Promise.resolve(insertResult)
        },
      }
    },
  }
}

Deno.test('logCampaignEvent - insere na tabela campaign_events com os campos corretos', async () => {
  const supabase = makeFakeSupabase({ error: null })
  await logCampaignEvent(supabase, {
    campaignId: 'camp-1',
    orgId: 'org-1',
    eventType: 'campaign_started',
    message: 'Campanha iniciada',
  })
  assertEquals(supabase.calls.length, 1)
  const call = supabase.calls[0] as { table: string; payload: Record<string, unknown> }
  assertEquals(call.table, 'campaign_events')
  assertEquals(call.payload.campaign_id, 'camp-1')
  assertEquals(call.payload.org_id, 'org-1')
  assertEquals(call.payload.event_type, 'campaign_started')
  assertEquals(call.payload.message, 'Campanha iniciada')
})

Deno.test('logCampaignEvent - severity default eh info quando omitido', async () => {
  const supabase = makeFakeSupabase({ error: null })
  await logCampaignEvent(supabase, {
    campaignId: 'camp-1',
    orgId: 'org-1',
    eventType: 'batch_sent',
  })
  const call = supabase.calls[0] as { payload: Record<string, unknown> }
  assertEquals(call.payload.severity, 'info')
})

Deno.test('logCampaignEvent - metadata default eh objeto vazio quando omitido', async () => {
  const supabase = makeFakeSupabase({ error: null })
  await logCampaignEvent(supabase, {
    campaignId: 'camp-1',
    orgId: 'org-1',
    eventType: 'batch_sent',
  })
  const call = supabase.calls[0] as { payload: Record<string, unknown> }
  assertEquals(call.payload.metadata, {})
})

Deno.test('logCampaignEvent - stepId omitido gera step_id null no payload', async () => {
  const supabase = makeFakeSupabase({ error: null })
  await logCampaignEvent(supabase, {
    campaignId: 'camp-1',
    orgId: 'org-1',
    eventType: 'campaign_started',
  })
  const call = supabase.calls[0] as { payload: Record<string, unknown> }
  assertEquals(call.payload.step_id, null)
})

Deno.test('logCampaignEvent - nunca lanca quando o insert falha (best-effort)', async () => {
  const supabase = makeFakeSupabase({ error: new Error('conexao perdida') })
  // Não deve lançar — apenas console.warn internamente.
  await logCampaignEvent(supabase, {
    campaignId: 'camp-1',
    orgId: 'org-1',
    eventType: 'campaign_started',
  })
})

Deno.test('logCampaignEvent - nunca lanca quando o proprio client.from() lanca', async () => {
  const supabase = {
    from() {
      throw new Error('client quebrado')
    },
  }
  // Não deve lançar mesmo com uma exceção síncrona no client.
  await logCampaignEvent(supabase, {
    campaignId: 'camp-1',
    orgId: 'org-1',
    eventType: 'campaign_started',
  })
})

Deno.test('logBatchSent - insere event_type batch_sent com metadata sent/failed/duration_ms', async () => {
  const supabase = makeFakeSupabase({ error: null })
  await logBatchSent(supabase, {
    campaignId: 'camp-1',
    orgId: 'org-1',
    sent: 8,
    failed: 2,
    durationMs: 1500,
  })
  assertEquals(supabase.calls.length, 1)
  const call = supabase.calls[0] as { payload: Record<string, unknown> }
  assertEquals(call.payload.event_type, 'batch_sent')
  assertEquals(call.payload.metadata, { sent: 8, failed: 2, duration_ms: 1500 })
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `deno test supabase/functions/_shared/campaign-events.test.ts`
Expected: FAIL — `Module not found "./campaign-events.ts"` (o arquivo ainda não existe).

- [ ] **Step 3: Implementar o helper**

```typescript
// supabase/functions/_shared/campaign-events.ts
//
// Log cronológico de eventos de campanha — histórico persistido (pausas,
// retomadas, lotes enviados, disparos de circuit breaker/sentinela) que hoje
// só existe como notificação transiente (sino) ou não existe (ex: falha de
// step de sequência só ia pro console.error).
//
// Best-effort: nunca lança. Uma falha ao logar um evento não pode interromper
// o envio real de mensagens — mesma filosofia dos notifications.insert()
// já espalhados por send-whatsapp/index.ts.

export interface LogCampaignEventParams {
  campaignId: string
  orgId: string
  eventType: string
  severity?: 'info' | 'warning' | 'error' | 'success'
  message?: string
  stepId?: string
  metadata?: Record<string, unknown>
}

export interface LogBatchSentParams {
  campaignId: string
  orgId: string
  sent: number
  failed: number
  durationMs: number
}

/**
 * Registra um evento na timeline da campanha. Nunca lança — falhas vão para
 * console.warn, pois logging não deve interromper o fluxo de envio real.
 */
export async function logCampaignEvent(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  params: LogCampaignEventParams,
): Promise<void> {
  try {
    const { error } = await supabase.from('campaign_events').insert({
      campaign_id: params.campaignId,
      org_id: params.orgId,
      step_id: params.stepId ?? null,
      event_type: params.eventType,
      severity: params.severity ?? 'info',
      message: params.message ?? null,
      metadata: params.metadata ?? {},
    })
    if (error) {
      console.warn('[campaign-events] falha ao inserir evento:', error.message)
    }
  } catch (err) {
    console.warn('[campaign-events] exceção ao inserir evento:', err instanceof Error ? err.message : String(err))
  }
}

/**
 * Wrapper de conveniência para o evento mais frequente (um por invocação de
 * lote enviado), evitando montar o objeto metadata na mão em cada call site.
 */
export async function logBatchSent(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  params: LogBatchSentParams,
): Promise<void> {
  await logCampaignEvent(supabase, {
    campaignId: params.campaignId,
    orgId: params.orgId,
    eventType: 'batch_sent',
    metadata: {
      sent: params.sent,
      failed: params.failed,
      duration_ms: params.durationMs,
    },
  })
}
```

- [ ] **Step 4: Rodar o teste e confirmar que passa**

Run: `deno test supabase/functions/_shared/campaign-events.test.ts`
Expected: PASS (8/8 testes)

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/campaign-events.ts supabase/functions/_shared/campaign-events.test.ts
git commit -m "feat(observability): helper logCampaignEvent/logBatchSent (best-effort)"
```

---

### Task 4: `deno check` no diretório de functions

**Files:**
- Nenhum arquivo novo — apenas verificação de tipos.

**Interfaces:**
- Consumes: Tasks 1-3 (nada a produzir).

- [ ] **Step 1: Rodar type-check**

Run: `deno check supabase/functions/_shared/campaign-events.ts`
Expected: sem erros de tipo.

- [ ] **Step 2: Se houver erro, corrigir e re-rodar**

Repetir o Step 1 até passar limpo. Não commitar nada nesta task se o Step 1 já passou de primeira (é só um gate, não gera diff).

---

### Task 5: Deploy guiado (migrations 264+265) e verificação funcional real

**Files:**
- Nenhum arquivo novo — deploy manual via SSH, seguindo o runbook já estabelecido em `Acessos/Servidor VPS.md`.

**Interfaces:**
- Consumes: Tasks 1-2 (as duas migrations SQL).

- [ ] **Step 1: Aplicar as duas migrations em produção via SSH**

Usar o script Python/paramiko já usado nesta sessão para os deploys anteriores (mesmo host/user/senha do runbook), executando cada migration com:

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres < supabase/migrations/264_campaign_events.sql
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres < supabase/migrations/265_campaign_error_breakdown_rpc.sql
```

(Adaptar para o padrão real de exec_command usado nos scripts anteriores desta sessão — ex: `ssh_insert_only.py` — que envia o SQL via `-c "<sql escapado>"` em vez de redirecionamento de arquivo, já que o script sobe pelo canal SSH e não tem o arquivo local disponível no container; ler o conteúdo da migration com Read e passar como string.)

**Confirmar com o usuário antes de executar este step — é uma mudança real em produção.**

- [ ] **Step 2: Verificar que a tabela e a RPC existem**

```sql
SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'campaign_events' ORDER BY ordinal_position;
SELECT proname FROM pg_proc WHERE proname = 'campaign_error_breakdown';
```

Expected: 9 colunas (`id, campaign_id, org_id, step_id, event_type, severity, message, metadata, created_at`); uma linha para `campaign_error_breakdown`.

- [ ] **Step 3: Teste funcional com dados de teste (nunca leads/campanhas reais)**

Usar o org de teste já usado nesta sessão (`1ebf2337-4e4e-4180-839b-3da2a7218f77`) e uma campanha de teste existente ou criada para o teste (`status='concluida'`, sem enviar nada de verdade):

```sql
-- Inserir um evento de teste
INSERT INTO campaign_events (campaign_id, org_id, event_type, severity, message, metadata)
SELECT id, org_id, 'campaign_started', 'info', 'Teste manual da Fase 1', '{}'::jsonb
FROM campaigns WHERE org_id = '1ebf2337-4e4e-4180-839b-3da2a7218f77' LIMIT 1;

-- Confirmar leitura
SELECT event_type, severity, message FROM campaign_events WHERE org_id = '1ebf2337-4e4e-4180-839b-3da2a7218f77';

-- Testar a RPC (via psql direto simula SECURITY DEFINER, mas o org-scoping real
-- só é exercido com um JWT de usuário real — validar isso na Fase 4 com Playwright
-- contra a UI, não aqui)
SELECT * FROM campaign_error_breakdown((SELECT id FROM campaigns WHERE org_id = '1ebf2337-4e4e-4180-839b-3da2a7218f77' LIMIT 1));

-- Limpar o evento de teste
DELETE FROM campaign_events WHERE message = 'Teste manual da Fase 1';
```

Expected: o evento aparece na leitura, a RPC retorna sem erro (vazio ou com linhas, dependendo se a campanha de teste tem recipients com `status='falhou'`), e a limpeza remove o evento de teste sem deixar rastro.

- [ ] **Step 4: Registrar no ledger de progresso**

Adicionar ao final de `.superpowers/sdd/progress.md`:

```
## Observabilidade de Campanhas — Fase 1 (Infraestrutura do log de eventos)
Task 1: complete (migration 264_campaign_events.sql)
Task 2: complete (migration 265_campaign_error_breakdown_rpc.sql)
Task 3: complete (_shared/campaign-events.ts + testes)
Task 4: complete (deno check limpo)
Task 5: complete (deploy em produção + verificação funcional com dados de teste)
```

## Self-Review

**Cobertura da spec (seção "Fase 1" da spec original):** migration `campaign_events` (Task 1) ✅, `_shared/campaign-events.ts` (Task 3) ✅, RPC `campaign_error_breakdown` (Task 2) ✅. Instrumentação dos backends fica para a Fase 3 — corretamente fora de escopo aqui.

**Placeholders:** nenhum "TBD"/"implementar depois" — todo código é completo e real, incluindo os 8 testes do helper e o SQL completo das duas migrations.

**Consistência de tipos:** `LogCampaignEventParams`/`LogBatchSentParams` (Task 3) usam exatamente os nomes de campo (`campaignId`, `orgId`, `eventType`, `stepId`, `metadata`) que a spec define para `logCampaignEvent`/`logBatchSent` — mesma assinatura que as Fases 2-3 vão consumir. A coluna `metadata` da migration (Task 1) é `jsonb NOT NULL DEFAULT '{}'`, e o helper (Task 3) sempre envia `metadata ?? {}` — nunca `null` — consistente com o `NOT NULL`.
