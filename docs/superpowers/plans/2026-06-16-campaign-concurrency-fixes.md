# Campaign Concurrency Fixes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminar dois riscos reais de concorrência em campanhas WhatsApp: (1) múltiplas campanhas ultrapassarem o limite diário de warm-up de uma instância e (2) o mesmo lead receber mensagens duplicadas de campanhas diferentes usando o mesmo número no mesmo dia; mais um aviso visual no frontend quando isso pode acontecer.

**Architecture:** A reserva de cota é feita dentro de `claim_campaign_recipients` com `FOR UPDATE` na nova tabela `instance_daily_quotas`, serializando campanhas concorrentes na mesma instância atomicamente. A deduplicação usa a tabela `lead_instance_contacted` consultada em batch após o claim e antes do loop de envio. O aviso no frontend é uma query passiva sobre campanhas ativas com a mesma instância.

**Tech Stack:** PostgreSQL (PL/pgSQL SECURITY DEFINER), Deno/TypeScript (Supabase Edge Functions), React + @tanstack/react-query + shadcn/ui (frontend). Supabase CLI para dry-run e deploy de migrations. Supabase Management API para deploy de edge functions em produção.

**Repo:** `c:\Users\santo\Documents\Github\diz-para`

---

## Mapa de Arquivos

| Ação | Arquivo | O que muda |
|---|---|---|
| Criar | `supabase/migrations/206_campaign_concurrency_fixes.sql` | Tabelas `instance_daily_quotas` + `lead_instance_contacted`, RPC `claim_campaign_recipients` atualizado, cron cleanup |
| Modificar | `supabase/functions/send-whatsapp/index.ts` | Passa `p_daily_limit`+`p_today` ao claim; filtro dedup antes do loop; insert `lead_instance_contacted` após sends (modo multi + modo legado) |
| Modificar | `src/pages/CampaignDetail.tsx` | Query de campanhas conflitantes + banner de aviso |

---

## Task 1: Migration 206 — Tabelas + RPC atualizado + cron cleanup

**Files:**
- Create: `supabase/migrations/206_campaign_concurrency_fixes.sql`

- [ ] **Step 1: Criar a migration**

```sql
-- supabase/migrations/206_campaign_concurrency_fixes.sql
-- Correções de concorrência de campanhas:
-- 1. instance_daily_quotas — reserva atômica de cota de warm-up por instância/dia
-- 2. lead_instance_contacted — deduplicação cross-campanha por lead/instância/dia
-- 3. claim_campaign_recipients — atualizado com reserva de cota opcional
-- 4. cron para limpar as duas tabelas diariamente

-- ─── 1. Tabela instance_daily_quotas ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.instance_daily_quotas (
  instance_id  uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,
  quota_date   date NOT NULL,
  reserved     integer NOT NULL DEFAULT 0,
  PRIMARY KEY (instance_id, quota_date)
);
-- Apenas service_role acessa (edge functions usam service_role que bypassa RLS)
ALTER TABLE public.instance_daily_quotas ENABLE ROW LEVEL SECURITY;

-- ─── 2. Tabela lead_instance_contacted ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.lead_instance_contacted (
  lead_id      uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  instance_id  uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,
  contact_date date NOT NULL,
  PRIMARY KEY (lead_id, instance_id, contact_date)
);
ALTER TABLE public.lead_instance_contacted ENABLE ROW LEVEL SECURITY;

-- Índice para a query de dedup (WHERE instance_id = X AND contact_date = Y AND lead_id IN (...))
CREATE INDEX IF NOT EXISTS idx_lic_instance_date
  ON public.lead_instance_contacted (instance_id, contact_date);

-- ─── 3. claim_campaign_recipients — adiciona reserva de cota ────────────────
-- Backward-compatible: os 2 novos params têm DEFAULT NULL.
-- Chamadas existentes sem esses params continuam funcionando.
CREATE OR REPLACE FUNCTION public.claim_campaign_recipients(
  p_campaign_id  uuid,
  p_batch_size   int,
  p_step_id      uuid    DEFAULT NULL,
  p_instance_id  uuid    DEFAULT NULL,
  p_daily_limit  integer DEFAULT NULL,
  p_today        date    DEFAULT NULL
)
RETURNS TABLE(id uuid, lead_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_effective_batch int := p_batch_size;
  v_reserved        integer;
  v_available       integer;
BEGIN
  -- Guard de isolamento de org (service_role tem my_org_id() = NULL → pula)
  IF public.my_org_id() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.campaigns
    WHERE id = p_campaign_id AND org_id = public.my_org_id()
  ) THEN
    RAISE EXCEPTION 'Campanha não encontrada ou sem permissão';
  END IF;

  -- Reserva atômica de cota (só quando instance_id + daily_limit + today fornecidos)
  IF p_instance_id IS NOT NULL
     AND p_daily_limit IS NOT NULL
     AND p_today IS NOT NULL
  THEN
    -- Garante que a linha da cota do dia existe
    INSERT INTO public.instance_daily_quotas (instance_id, quota_date, reserved)
    VALUES (p_instance_id, p_today, 0)
    ON CONFLICT (instance_id, quota_date) DO NOTHING;

    -- Pessimistic lock: serializa campanhas concorrentes na mesma instância/dia
    SELECT reserved INTO v_reserved
    FROM public.instance_daily_quotas
    WHERE instance_id = p_instance_id AND quota_date = p_today
    FOR UPDATE;

    v_available := GREATEST(0, p_daily_limit - v_reserved);
    IF v_available = 0 THEN
      RETURN;  -- Cota esgotada → retorna resultado vazio, campanha para
    END IF;

    v_effective_batch := LEAST(p_batch_size, v_available);

    UPDATE public.instance_daily_quotas
    SET reserved = reserved + v_effective_batch
    WHERE instance_id = p_instance_id AND quota_date = p_today;
  END IF;

  -- Reset de orphans (recipients presos em 'processando' por > 10 minutos)
  UPDATE public.campaign_recipients
  SET status = 'pendente', claimed_at = NULL
  WHERE campaign_id = p_campaign_id
    AND status = 'processando'
    AND claimed_at < NOW() - INTERVAL '10 minutes';

  -- Claim atômico com tamanho efetivo do lote
  RETURN QUERY
  WITH to_claim AS (
    SELECT cr.id
    FROM public.campaign_recipients cr
    WHERE cr.campaign_id = p_campaign_id
      AND cr.status = 'pendente'
      AND (p_step_id IS NULL OR cr.step_id = p_step_id)
      AND (p_instance_id IS NULL OR cr.whatsapp_instance_id = p_instance_id)
    ORDER BY cr.id
    LIMIT v_effective_batch
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.campaign_recipients cr
  SET status     = 'processando',
      claimed_at = NOW()
  FROM to_claim
  WHERE cr.id = to_claim.id
  RETURNING cr.id, cr.lead_id;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_campaign_recipients(uuid,int,uuid,uuid,integer,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_campaign_recipients(uuid,int,uuid,uuid,integer,date)
  TO service_role;

-- ─── 4. Limpeza diária das duas novas tabelas ────────────────────────────────
SELECT cron.unschedule('cleanup-campaign-concurrency-tables') WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'cleanup-campaign-concurrency-tables'
);
SELECT cron.schedule(
  'cleanup-campaign-concurrency-tables',
  '30 3 * * *',
  $$
    DELETE FROM public.instance_daily_quotas
    WHERE quota_date < CURRENT_DATE - INTERVAL '7 days';
    DELETE FROM public.lead_instance_contacted
    WHERE contact_date < CURRENT_DATE - INTERVAL '7 days';
  $$
);
```

- [ ] **Step 2: Dry-run da migration para validar sintaxe**

```bash
cd c:\Users\santo\Documents\Github\diz-para
supabase db push --dry-run
```

Esperado: sem erros. Se houver erro de sintaxe SQL, corrija antes de continuar.

- [ ] **Step 3: Aplicar a migration**

```bash
supabase db push
```

Esperado: `Applying migration 206_campaign_concurrency_fixes.sql... done`

- [ ] **Step 4: Verificar as tabelas e a RPC no banco**

Execute via Supabase SQL Editor ou via `supabase db execute`:

```sql
-- Verificar que as tabelas existem
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('instance_daily_quotas', 'lead_instance_contacted');
-- Esperado: 2 linhas

-- Verificar que a RPC tem os novos parâmetros
SELECT proname, pg_get_function_arguments(oid)
FROM pg_proc
WHERE proname = 'claim_campaign_recipients';
-- Esperado: signature inclui p_daily_limit integer, p_today date

-- Verificar o cron job
SELECT jobname, schedule, command FROM cron.job
WHERE jobname = 'cleanup-campaign-concurrency-tables';
-- Esperado: 1 linha
```

- [ ] **Step 5: Verificar RLS nas novas tabelas**

```sql
-- Tentar SELECT como role 'authenticated' (deve retornar 0 rows ou error, não dados)
SET ROLE authenticated;
SELECT COUNT(*) FROM public.instance_daily_quotas;
-- Esperado: error "permission denied" ou 0 rows (RLS bloqueando)
RESET ROLE;
```

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/206_campaign_concurrency_fixes.sql
git commit -m "feat(campaigns): migration 206 — quota atômica + dedup cross-campanha"
```

---

## Task 2: Edge Function — Quota atômica no modo multi-instância

**Context:** No arquivo `send-whatsapp/index.ts`, o loop multi-instância fica entre as linhas ~521 e ~974. Para cada `config` (chip ativo), o código faz:
- Linha 550: `const warmupInst = getWarmupState(instData.connected_at)` — warmup desta instância
- Linha 575: `const instCapHit = Number.isFinite(warmupInst.maxPerDay) && instTotalToday >= warmupInst.maxPerDay`
- Linhas 608-613: claim sem `p_daily_limit`/`p_today` (a corrigir)

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts` (linhas ~608-613)

- [ ] **Step 1: Localizar a chamada do claim no modo multi-instância**

No arquivo, procure pelo bloco (deve estar em torno da linha 608):
```typescript
const { data: claimedRowsMulti } = await supabase.rpc('claim_campaign_recipients', {
  p_campaign_id: campaign_id,
  p_batch_size: batchSize,
  p_step_id: step_id ?? null,
  p_instance_id: config.instance_id,
})
```

- [ ] **Step 2: Substituir o claim do modo multi com p_daily_limit e p_today**

Substitua o bloco acima por:
```typescript
const instDailyLimit = Number.isFinite(warmupInst.maxPerDay) ? warmupInst.maxPerDay : null
const { data: claimedRowsMulti } = await supabase.rpc('claim_campaign_recipients', {
  p_campaign_id: campaign_id,
  p_batch_size: batchSize,
  p_step_id: step_id ?? null,
  p_instance_id: config.instance_id,
  p_daily_limit: instDailyLimit,
  p_today: today as unknown as string,
})
```

> Nota: `today` é uma string `YYYY-MM-DD` em BRT. O PostgreSQL aceita string ISO como `date`. O cast `as unknown as string` evita erro de tipo do TypeScript (o tipo gerado espera `Date`, mas string funciona no runtime).

- [ ] **Step 3: Verificar TypeScript**

```bash
cd c:\Users\santo\Documents\Github\diz-para
npx tsc -b 2>&1
```

Esperado: sem erros. Se houver erro de tipo no param `p_today`, ajuste o cast (ex: `p_today: today as unknown as Date`).

- [ ] **Step 4: Commit parcial**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "fix(campaigns): passa p_daily_limit ao claim no modo multi-instância"
```

---

## Task 3: Edge Function — Deduplicação cross-campanha (ambos os modos)

**Context:** A deduplicação tem duas partes por modo:
- **Antes do loop de envio**: consultar `lead_instance_contacted` e filtrar leads já contatados hoje.
- **Após o loop de envio**: inserir os leads enviados com sucesso na tabela.

No modo multi, o sucesso é marcado em torno da linha 787 (`totalSentMulti++`).
No modo legado, o loop começa na linha ~1083.

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts`

- [ ] **Step 1: Adicionar dedup ANTES do loop de envio no modo multi-instância**

Após o bloco de verificação de conexão (após `continue` por instância desconectada, em torno da linha 654) e antes da declaração do loop `for (let i = 0; i < recipientsMulti.length; i++)` (linha ~657), adicione:

```typescript
      // ── Deduplicação cross-campanha: filtrar leads já contatados hoje ─────────
      // Evita que o mesmo lead receba mensagem de duas campanhas pelo mesmo número no mesmo dia.
      let filteredRecipientsMulti = recipientsMulti
      const claimedWithLeadIds = (claimedRowsMulti as { id: string; lead_id: string }[])
      const dedupeLeadIds = claimedWithLeadIds.map(r => r.lead_id)

      if (dedupeLeadIds.length > 0) {
        const { data: alreadyContacted } = await supabase
          .from('lead_instance_contacted')
          .select('lead_id')
          .eq('instance_id', config.instance_id)
          .eq('contact_date', today)
          .in('lead_id', dedupeLeadIds)

        const contactedSet = new Set(
          (alreadyContacted ?? []).map(r => r.lead_id as string)
        )

        if (contactedSet.size > 0) {
          const skipIds = claimedWithLeadIds
            .filter(r => contactedSet.has(r.lead_id))
            .map(r => r.id)

          if (skipIds.length > 0) {
            await supabase.from('campaign_recipients')
              .update({ status: 'enviado' })
              .in('id', skipIds)
          }

          const keepIds = new Set(
            claimedWithLeadIds
              .filter(r => !contactedSet.has(r.lead_id))
              .map(r => r.id)
          )
          filteredRecipientsMulti = recipientsMulti.filter(r => keepIds.has(r.id))
        }
      }

      if (filteredRecipientsMulti.length === 0) continue
      // ── Fim da deduplicação ──────────────────────────────────────────────────
```

- [ ] **Step 2: Trocar recipientsMulti pelo filteredRecipientsMulti no loop de envio**

Localize a linha `for (let i = 0; i < recipientsMulti.length; i++)` (deve estar logo após o bloco que você acabou de adicionar) e substitua `recipientsMulti` por `filteredRecipientsMulti`:

```typescript
      // Antes:
      // for (let i = 0; i < recipientsMulti.length; i++) {
      //   const recipient = recipientsMulti[i]

      // Depois:
      const sentLeadIdsMulti: string[] = []
      for (let i = 0; i < filteredRecipientsMulti.length; i++) {
        const recipient = filteredRecipientsMulti[i]
```

- [ ] **Step 3: Registrar leads enviados com sucesso no modo multi**

Localize a linha `totalSentMulti++` (linha ~787) e logo ANTES dela adicione:
```typescript
          sentLeadIdsMulti.push(recipient.lead_id as string)
          totalSentMulti++
```

- [ ] **Step 4: Inserir leads contatados após o loop multi**

Após o fechamento do loop `for` do modo multi (após a linha `} // fim for recipientsMulti`) e antes do `if (i < recipientsMulti.length - 1)` block — na verdade, APÓS o bloco `for` completo (em torno da linha 834), adicione:

```typescript
      // Registrar leads contatados com sucesso (deduplicação futura cross-campanha)
      if (sentLeadIdsMulti.length > 0) {
        await supabase.from('lead_instance_contacted').upsert(
          sentLeadIdsMulti.map(lead_id => ({
            lead_id,
            instance_id: config.instance_id,
            contact_date: today,
          })),
          { onConflict: 'lead_id,instance_id,contact_date', ignoreDuplicates: true }
        )
      }
```

- [ ] **Step 5: Adicionar dedup no modo legado**

No modo legado, o claim está na linha ~981 (variável `claimedRows`). Após a query que busca dados completos dos recipients (linhas 990-995, variável `recipients`) e antes do bloco de verificação de conexão (linha ~1020), adicione:

```typescript
  // ── Deduplicação cross-campanha (modo legado) ────────────────────────────
  const legacyInstanceId = (campaign as Record<string, unknown>).whatsapp_instance_id as string | null
  let filteredRecipients = recipients
  const legacyClaimedWithLeadIds = (claimedRows ?? []) as { id: string; lead_id: string }[]

  if (legacyInstanceId && legacyClaimedWithLeadIds.length > 0) {
    const legacyLeadIds = legacyClaimedWithLeadIds.map(r => r.lead_id)
    const { data: alreadyContactedLegacy } = await supabase
      .from('lead_instance_contacted')
      .select('lead_id')
      .eq('instance_id', legacyInstanceId)
      .eq('contact_date', today)
      .in('lead_id', legacyLeadIds)

    const contactedSetLegacy = new Set(
      (alreadyContactedLegacy ?? []).map(r => r.lead_id as string)
    )

    if (contactedSetLegacy.size > 0) {
      const skipIdsLegacy = legacyClaimedWithLeadIds
        .filter(r => contactedSetLegacy.has(r.lead_id))
        .map(r => r.id)

      if (skipIdsLegacy.length > 0) {
        await supabase.from('campaign_recipients')
          .update({ status: 'enviado' })
          .in('id', skipIdsLegacy)
      }

      const keepIdsLegacy = new Set(
        legacyClaimedWithLeadIds
          .filter(r => !contactedSetLegacy.has(r.lead_id))
          .map(r => r.id)
      )
      filteredRecipients = (recipients ?? []).filter(r => keepIdsLegacy.has(r.id))
    }
  }

  if (legacyInstanceId && filteredRecipients.length === 0 && recipients && recipients.length > 0) {
    // Todos já foram contatados hoje → nada a enviar neste lote
    return new Response(JSON.stringify({ sent: 0, deduped: recipients.length }), {
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  // ── Fim da deduplicação legado ───────────────────────────────────────────
```

- [ ] **Step 6: Trocar `recipients` por `filteredRecipients` no loop legado**

Localize `for (let i = 0; i < recipients.length; i++)` (linha ~1083) e mude para:

```typescript
  const sentLeadIdsLegacy: string[] = []
  for (let i = 0; i < filteredRecipients.length; i++) {
    const recipient = filteredRecipients[i]
```

- [ ] **Step 7: Registrar leads no modo legado após envio bem-sucedido**

Localize no loop legado onde `sent++` é incrementado (deve estar logo após o UPDATE de `status: 'enviado'`). Logo ANTES de `sent++`, adicione:

```typescript
          sentLeadIdsLegacy.push(recipient.lead_id as string)
          sent++
```

Após o fechamento do loop `for` do legado (linha ~1368, antes de `atomic_increment_sent_today`), adicione:

```typescript
  // Registrar leads contatados com sucesso (deduplicação futura cross-campanha)
  if (legacyInstanceId && sentLeadIdsLegacy.length > 0) {
    await supabase.from('lead_instance_contacted').upsert(
      sentLeadIdsLegacy.map(lead_id => ({
        lead_id,
        instance_id: legacyInstanceId,
        contact_date: today,
      })),
      { onConflict: 'lead_id,instance_id,contact_date', ignoreDuplicates: true }
    )
  }
```

- [ ] **Step 8: Verificar TypeScript**

```bash
cd c:\Users\santo\Documents\Github\diz-para
npx tsc -b 2>&1
```

Esperado: sem erros. Corrija qualquer erro de tipo antes de continuar.

- [ ] **Step 9: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "fix(campaigns): deduplicação cross-campanha — lead_instance_contacted (multi + legado)"
```

---

## Task 4: Deploy das Edge Functions

**Files:**
- Deploy: `supabase/functions/send-whatsapp`

- [ ] **Step 1: Verificar que o arquivo tem as mudanças das Tasks 2 e 3**

```bash
git diff HEAD~2 -- supabase/functions/send-whatsapp/index.ts | head -80
```

Deve mostrar as adições de `p_daily_limit`, `filteredRecipientsMulti`, `lead_instance_contacted`.

- [ ] **Step 2: Deploy da edge function via Management API**

```bash
$SUPABASE_REF = "ekexwfgkvimblauzuybn"
$TOKEN = "<SUPABASE_ACCESS_TOKEN>"  # Personal Access Token do Supabase

# Empacotar a função
cd c:\Users\santo\Documents\Github\diz-para\supabase\functions\send-whatsapp
Compress-Archive -Path . -DestinationPath ..\..\send-whatsapp.zip -Force

# Deploy
Invoke-RestMethod -Uri "https://api.supabase.com/v1/projects/$SUPABASE_REF/functions/deploy?slug=send-whatsapp" `
  -Method POST `
  -Headers @{ "Authorization" = "Bearer $TOKEN" } `
  -ContentType "multipart/form-data" `
  -InFile ..\..\send-whatsapp.zip
```

Esperado: resposta com `"slug": "send-whatsapp"` e novo version number.

- [ ] **Step 3: Verificar versão deployada**

```bash
Invoke-RestMethod -Uri "https://api.supabase.com/v1/projects/$SUPABASE_REF/functions/send-whatsapp" `
  -Headers @{ "Authorization" = "Bearer $TOKEN" }
```

Esperado: `version` maior que o anterior.

---

## Task 5: Frontend — Banner de aviso de campanha conflitante

**Context:** `CampaignDetail.tsx` exibe os detalhes de uma campanha. Quando a campanha está em status `rascunho` ou `agendada` e usa a mesma instância WhatsApp que outra campanha `enviando`, o usuário deve ver um aviso antes de disparar.

**Files:**
- Modify: `src/pages/CampaignDetail.tsx`

- [ ] **Step 1: Adicionar a query de conflito após as queries existentes**

No arquivo `src/pages/CampaignDetail.tsx`, após o último `useQuery` existente (em torno da linha 175), adicione:

```typescript
  // Campanhas conflitantes: mesma instância WhatsApp com status 'enviando'
  const { data: conflictingCampaigns } = useQuery<{ id: string; name: string }[]>({
    queryKey: ['campaign-conflicts', campaign?.id, campaign?.whatsapp_instance_id],
    queryFn: async () => {
      if (!campaign?.whatsapp_instance_id) return []
      const { data } = await supabase
        .from('campaigns')
        .select('id, name')
        .eq('whatsapp_instance_id', campaign.whatsapp_instance_id)
        .eq('status', 'enviando')
        .neq('id', campaign.id!)
        .limit(5)
      return data ?? []
    },
    enabled: !!campaign?.id &&
             !!campaign?.whatsapp_instance_id &&
             ['rascunho', 'agendada'].includes(campaign?.status ?? ''),
  })
```

- [ ] **Step 2: Adicionar o banner de aviso no JSX**

No JSX de `CampaignDetail.tsx`, localize onde o status da campanha é exibido (deve haver um `<Badge>` com o status, em torno das primeiras linhas do `return`). Logo APÓS esse Badge ou logo ANTES dos botões de ação (Disparar/Pausar), adicione:

```tsx
          {/* Aviso: campanha conflitante usando a mesma conexão */}
          {conflictingCampaigns && conflictingCampaigns.length > 0 && (
            <div className="flex items-start gap-2 rounded-lg border border-yellow-500/30 bg-yellow-500/10 px-4 py-3 text-sm text-yellow-200">
              <WarningCircle className="mt-0.5 shrink-0" size={16} weight="fill" />
              <span>
                <strong>Atenção:</strong>{' '}
                {conflictingCampaigns.length === 1
                  ? `A campanha "${conflictingCampaigns[0].name}" já está enviando pelo mesmo número.`
                  : `${conflictingCampaigns.length} campanhas estão enviando pelo mesmo número.`}
                {' '}Leads em ambas podem receber mensagens duplicadas no mesmo dia.
              </span>
            </div>
          )}
```

> `WarningCircle` já está importado no topo do arquivo (linha 13).

- [ ] **Step 3: Verificar TypeScript**

```bash
cd c:\Users\santo\Documents\Github\diz-para
npx tsc -b 2>&1
```

Esperado: sem erros.

- [ ] **Step 4: Testar visualmente**

```bash
cd c:\Users\santo\Documents\Github\diz-para
pnpm dev
```

1. Abra uma campanha em status `rascunho` que usa uma conexão WhatsApp.
2. Se houver outra campanha `enviando` com a mesma conexão, o banner amarelo deve aparecer.
3. Se não houver campanha conflitante, o banner não deve aparecer (query retorna `[]`).
4. Se a campanha está em `enviando` ou `concluida`, o banner não deve aparecer (`enabled: false`).

- [ ] **Step 5: Commit**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "feat(campaigns): aviso de campanha conflitante no mesmo número WhatsApp"
```

---

## Task 6: Push + Deploy final

- [ ] **Step 1: Verificar todos os commits**

```bash
git log origin/main..HEAD --oneline
```

Esperado: pelo menos 4 commits (migration + 2 edge function + frontend).

- [ ] **Step 2: Push para GitHub**

```bash
git push origin main
```

- [ ] **Step 3: Validação end-to-end pós-deploy**

Execute estas verificações no Supabase SQL Editor:

```sql
-- 1. Verificar que instance_daily_quotas está vazia (nenhum envio ainda)
SELECT COUNT(*) FROM public.instance_daily_quotas;
-- Esperado: 0

-- 2. Verificar que lead_instance_contacted está vazia
SELECT COUNT(*) FROM public.lead_instance_contacted;
-- Esperado: 0

-- 3. Simular um claim com quota (deve funcionar)
SELECT * FROM public.claim_campaign_recipients(
  '<uuid-de-campanha-real>',
  5,
  NULL,
  '<uuid-de-instancia-real>',
  100,   -- limite = 100
  CURRENT_DATE
);
-- Esperado: rows retornadas (se houver pendentes) e instance_daily_quotas agora tem 1 row

-- 4. Verificar que a quota foi reservada
SELECT * FROM public.instance_daily_quotas;
-- Esperado: 1 row com reserved = N (N = claims retornados na query anterior)

-- 5. Simular segundo claim concorrente quando quota esgotada
SELECT * FROM public.claim_campaign_recipients(
  '<uuid-de-campanha-real>',
  5,
  NULL,
  '<uuid-de-instancia-real>',
  5,   -- limite = 5, mas já reservamos N acima → se N >= 5, retorna vazio
  CURRENT_DATE
);
-- Esperado: 0 rows (cota esgotada)
```

- [ ] **Step 4: Acionar build no EasyPanel para o frontend**

Trigger deploy no EasyPanel para incluir a mudança no `CampaignDetail.tsx`.

---

## Checklist de Segurança (bug-hunter + security-review)

Verifique estes pontos antes de fechar cada task:

**Migration 206:**
- [ ] `SECURITY DEFINER` na RPC + `SET search_path = public` → previne privilege escalation via search_path injection
- [ ] Guard `my_org_id()` preservado → nenhuma campanha de outra org pode ser claimada
- [ ] RLS habilitado nas duas novas tabelas sem políticas para `authenticated` → nenhum usuário logado acessa diretamente
- [ ] `FOR UPDATE` na linha de quota sem `SKIP LOCKED` → serializa intencionalmente (não pula, queremos o bloqueio)
- [ ] `ON CONFLICT DO NOTHING` no INSERT de quota → idempotente, sem erro se já existe

**Edge Function:**
- [ ] `instance_id` e `lead_id` na dedup query vêm do banco (não do request do usuário) → nenhuma injeção possível
- [ ] `upsert` com `ignoreDuplicates: true` → idempotente, retry seguro
- [ ] `legacyInstanceId` derivado de `campaign.whatsapp_instance_id` (dado do banco, não do request) → sem IDOR
- [ ] Leads "skipped" por dedup recebem `status: 'enviado'` → não ficam presos em `processando` e não bloqueiam o progresso da campanha

**Frontend:**
- [ ] Query de conflito usa `supabase` (não `db`) — apenas leitura → correto
- [ ] `enabled: false` quando campanha não é `rascunho`/`agendada` → sem queries desnecessárias durante envio
- [ ] Aviso é informativo, não bloqueante → usuário mantém controle
- [ ] Não expõe dados de outras orgs: query filtra pela `org_id` implicitamente via RLS

---

## Cobertura dos Riscos Identificados

| Risco | Corrigido em | Mecanismo |
|---|---|---|
| Warm-up excedido por campanhas paralelas | Task 1 + Task 2 | `FOR UPDATE` em `instance_daily_quotas` serializa o claim |
| Double-send: mesmo lead em 2 campanhas | Task 1 + Task 3 | Consulta + insert em `lead_instance_contacted` |
| Usuário não sabe do conflito | Task 5 | Banner de aviso em `CampaignDetail` |
| Dados antigos acumulando no banco | Task 1 (cron) | pg_cron deleta rows com > 7 dias |
