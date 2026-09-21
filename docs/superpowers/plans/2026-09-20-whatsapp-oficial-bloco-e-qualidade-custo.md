# Bloco E — Proteção de Qualidade e Custo (WhatsApp Oficial) — Plano de Implementação

> **STATUS: CONCLUÍDO em 2026-09-21.** 7 tasks implementadas, revisadas, deployadas em produção e verificadas ao vivo na org "DizPara Admin". Migration 522 aplicada (kill-switch, `pause_reason='quality_degraded'`, coluna `wamid`, seed de preços BR). 14 arquivos de Edge Function/`_shared` redeployados, boot-health-check limpo (nenhum 500), frontend deployado e confirmado por string literal real nos 2 chunks afetados (`Connections-*.js`, `AdminOrgDetail-*.js`). **Achado real na Task 1** (migration): a lista de valores válidos de `campaigns.pause_reason` estava desatualizada no research do plano (371 sozinha não bastava — 487 tinha acrescentado `wa_disconnected` depois, sem estar documentado) — pego no dry-run antes de aplicar, registrado no CLAUDE.md como nova instância da armadilha "lógica perdida ao reescrever a partir de migration antiga". **Achado real de arquitetura na Task 2**: `canUseAiQualify` na verdade libera `inicial`/`pro`/`business` (não só pro/business como o plano assumia) — `canUseOfficialWhatsApp` foi implementado deliberadamente mais restritivo (só pro/business), documentado no código. **Achado real de modelo de negócio** (pesquisa web ativa durante o desenho do plano, não estava no macro plano original): a Meta migrou de cobrança por conversa (CBP) pra cobrança por mensagem entregue (PMP) em jul/2025 — corrigido o dedup de `whatsapp_official_usage_log` de `conversation_id` pra `wamid`; registrado no CLAUDE.md. **Teste ao vivo do kill-switch**: ciclo completo bloquear→confirmar no banco→desbloquear→confirmar no banco, via clique real na UI do admin (não só chamada de API) — funcionou nos dois sentidos. **Teste ao vivo do metering de custo**: mensagem de texto real enviada e recebida com sucesso pelo webhook pós-deploy (confirma zero regressão), mas **nenhuma linha de custo foi gerada — comportamento correto**, não bug: sob o modelo PMP, texto livre sem template dentro da janela de 24h é sempre gratuito; só template MARKETING/UTILITY(fora-CSW)/AUTHENTICATION(fora-CSW) gera evento faturável real, e não havia template aprovado ativo pra testar isso sem criar um novo na Meta — fica como confirmação pendente pra quando houver uma campanha de template real. Simulação de qualidade RED não foi reproduzida contra a API real da Meta (não é possível forçar isso de fora) — coberta por 4 testes unitários dedicados na Task 6 (RED bloqueia, kill-switch bloqueia, plano inelegível bloqueia, caminho feliz não chama RPC), aceito como evidência suficiente já que a lógica não depende de nenhuma peculiaridade da API real. Suíte completa: 541 testes passando, 0 regressão no caminho Evolution.
>
> **Próximo passo do macro plano**: Blocos D (Coexistência) e F (Painel dedicado) ainda pendentes — D depende de 0+A (feito) mas precisa de um número de telefone dedicado pra testar coexistência de verdade; F consome dados de custo/qualidade que agora existem graças a este bloco.

> **Para quem for executar:** USE o skill `superpowers:subagent-driven-development` para implementar este plano tarefa por tarefa. Passos usam `- [ ]` para rastreamento.

**Goal:** Fechar 3 lacunas de risco real em produção no canal WhatsApp oficial (Meta Cloud API): (1) nenhuma reação a degradação de qualidade do número, (2) nenhuma visibilidade de custo real, (3) qualquer plano pago consegue conectar sem gate — e adicionar um kill-switch administrativo, já que o app é Tech Provider compartilhado por todos os clientes.

**Arquitetura:** Reaproveita 100% de infraestrutura já existente e em produção (tabela `whatsapp_official_usage_log`/`whatsapp_conversation_prices` da migration 516, padrão `notifications.insert` já usado no próprio webhook, padrão `canUseAiQualify`/`PLAN_FEATURE_MATRIX`, padrão `disableExcessFlows`, padrão `suspendOrg` do admin-actions). Nenhuma abstração nova além do estritamente necessário — um helper de elegibilidade compartilhado entre os 3 motores de envio (trigger-processor, flow-processor, send-whatsapp), e um helper de metering de custo usado só no webhook.

**Tech Stack:** Supabase self-hosted (Postgres + Edge Functions Deno), React/Vite, TypeScript.

**Achado crítico desta pesquisa (NÃO estava no texto original do macro plano):** a Meta migrou o modelo de cobrança de "por conversa" (CBP) para "por mensagem entregue" (PMP) em julho de 2025. O `pricing_model` que chega no webhook de status hoje é `"PMP"`, não mais `"CBP"`. A tabela `whatsapp_official_usage_log` (migration 516) foi desenhada sob a suposição antiga: tem um índice único de dedup em `(conversation_id, category)`, pensado pra reentrega de webhook de UMA conversa. Sob PMP isso não é mais a chave certa — a granularidade de cobrança agora é por MENSAGEM, e o dedup correto é pelo `wamid` (id da própria mensagem, que já usamos em todo o resto do sistema pra dedup). Este plano corrige isso adicionando uma coluna `wamid` com índice único, sem quebrar a coluna `conversation_id` existente (fica populada quando o payload trouxer, mas não é mais a chave de dedup).

**Preços de referência (seed inicial, Brasil, USD por mensagem) — fontes de mercado, NÃO o rate card oficial interativo da Meta** (a página oficial `whatsappbusiness.com/products/platform-pricing` é uma calculadora JS que não expõe os números em texto estático — confirmado por tentativa de fetch nesta sessão): Marketing ≈ US$ 0,0625 (bem confirmado, citado em múltiplas fontes agregadoras 2026); Utility ≈ US$ 0,008 (derivado de R$0,04–0,05 ÷ câmbio ~5,40); Authentication ≈ US$ 0,032 (derivado de R$0,15–0,19 ÷ ~5,40); Service = US$ 0 (sempre gratuita). Cada linha do seed leva `source = 'estimativa_mercado_2026_09_20_pendente_confirmacao_oficial'` para deixar claro que precisa ser confirmado manualmente no painel de preços do WhatsApp Manager de um cliente real antes de virar número confiável pra faturamento — este projeto está pré-lançamento (zero cliente pagando o canal oficial ainda), então a imprecisão é aceitável por ora, mas não deve ficar disfarçada de precisa.

---

### Task 1: Migration 522 — kill-switch, pause_reason novo, wamid na tabela de custo, seed de preços

**Files:**
- Create: `supabase/migrations/522_whatsapp_official_quality_cost_gate.sql`

- [x] **Step 1: Ler os arquivos-fonte antes de escrever a migration**

Ler inteiro `supabase/migrations/371_campaigns_pause_reason_org_suspended.sql` — ele contém o `ALTER TABLE campaigns ... DROP CONSTRAINT ... ADD CONSTRAINT ...` que adicionou `'org_suspended'` à lista de `pause_reason` válidos. Copiar o nome EXATO da constraint e a lista completa de valores atuais (pesquisa desta sessão confirmou que hoje são: `'user', 'daily_limit', 'rate_limit', 'error', 'no_engagement', 'org_suspended'` — mas o arquivo real é a fonte da verdade, não este texto).

Ler inteiro `supabase/migrations/516_whatsapp_official_tables.sql` (schema de `whatsapp_official_usage_log` e `whatsapp_conversation_prices`, já citado no research desta sessão).

Ler inteiro `supabase/migrations/307_whatsapp_interactive.sql` na região do `ADD COLUMN IF NOT EXISTS interactive_messages_enabled` — é o padrão de "boolean feature-flag por org" que este kill-switch replica.

- [x] **Step 2: Escrever a migration**

```sql
-- Migration 522: Bloco E (Qualidade + Custo) da API oficial do WhatsApp.
--
-- 1. Kill-switch administrativo por org (mesmo padrão de
--    interactive_messages_enabled, migration 307): boolean simples, não
--    suspende a org inteira, só bloqueia o canal oficial. Necessário porque
--    o app da Meta é Tech Provider único compartilhado por TODOS os
--    clientes do DizPara -- abuso de 1 cliente pode arriscar o app inteiro.
--
-- 2. Novo pause_reason 'quality_degraded' para campanhas pausadas
--    automaticamente quando a instância cai pra qualidade RED.
--
-- 3. Coluna wamid + índice único em whatsapp_official_usage_log: a Meta
--    migrou de cobrança por CONVERSA (modelo CBP) pra cobrança por MENSAGEM
--    ENTREGUE (modelo PMP) em julho/2025 -- confirmado via pesquisa nesta
--    sessão (pricing_model do webhook de status hoje vem como "PMP", não
--    mais "CBP"). O índice único original em (conversation_id, category) da
--    migration 516 foi desenhado sob o modelo antigo; sob PMP a granularidade
--    de cobrança é por mensagem, então o dedup correto é por wamid (mesma
--    chave que já usamos pra dedup de webhook em geral). conversation_id
--    continua existindo e sendo populado quando o payload trouxer, só deixa
--    de ser a chave de dedup.
--
-- 4. Seed inicial de whatsapp_conversation_prices pro Brasil -- ver nota no
--    plano docs/superpowers/plans/2026-09-20-whatsapp-oficial-bloco-e-qualidade-custo.md:
--    valores de fontes de mercado, NÃO o rate card oficial (que é uma
--    calculadora JS sem números em texto estático), marcados com source
--    explícito de "pendente confirmação oficial" -- aceitável por ora
--    porque o projeto ainda está pré-lançamento pro canal oficial (zero
--    cliente pagando de verdade), mas não deve ficar disfarçado de preciso.

-- 1. Kill-switch por org.
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS official_whatsapp_blocked boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS official_whatsapp_blocked_reason text,
  ADD COLUMN IF NOT EXISTS official_whatsapp_blocked_at timestamptz;

-- 2. Novo pause_reason. Constraint/valores exatos confirmados por leitura de
--    371_campaigns_pause_reason_org_suspended.sql no Step 1 -- ajustar nome
--    da constraint abaixo se divergir do que foi lido.
ALTER TABLE public.campaigns DROP CONSTRAINT IF EXISTS campaigns_pause_reason_check;
ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_pause_reason_check
  CHECK (pause_reason IS NULL OR pause_reason IN (
    'user', 'daily_limit', 'rate_limit', 'error', 'no_engagement',
    'org_suspended', 'quality_degraded'
  ));

-- 3. wamid pra dedup correto sob o modelo PMP.
ALTER TABLE public.whatsapp_official_usage_log
  ADD COLUMN IF NOT EXISTS wamid text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_official_usage_log_wamid
  ON public.whatsapp_official_usage_log (wamid)
  WHERE wamid IS NOT NULL;

-- 4. Seed de preços de referência (Brasil). Ver nota de fonte no cabeçalho.
INSERT INTO public.whatsapp_conversation_prices (country, category, price_usd, effective_from, source)
VALUES
  ('BR', 'MARKETING', 0.0625, CURRENT_DATE, 'estimativa_mercado_2026_09_20_pendente_confirmacao_oficial'),
  ('BR', 'UTILITY', 0.008, CURRENT_DATE, 'estimativa_mercado_2026_09_20_pendente_confirmacao_oficial'),
  ('BR', 'AUTHENTICATION', 0.032, CURRENT_DATE, 'estimativa_mercado_2026_09_20_pendente_confirmacao_oficial'),
  ('BR', 'SERVICE', 0, CURRENT_DATE, 'estimativa_mercado_2026_09_20_pendente_confirmacao_oficial')
ON CONFLICT (country, category, effective_from) DO NOTHING;

COMMENT ON COLUMN public.organizations.official_whatsapp_blocked IS
  'Kill-switch administrativo do canal WhatsApp oficial (Meta). Não suspende a org inteira -- só bloqueia envio via provider=meta_official. Setado via admin-actions (ação setOfficialWhatsAppBlocked).';
```

- [x] **Step 3: Dry-run em transação via SSH**

```bash
ssh root@<host> "docker exec -i <postgres_container> psql -U postgres -d postgres" <<'EOF'
BEGIN;
\i /caminho/pra/522_whatsapp_official_quality_cost_gate.sql
SELECT column_name FROM information_schema.columns WHERE table_name = 'organizations' AND column_name LIKE 'official_whatsapp%';
SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'campaigns_pause_reason_check';
SELECT country, category, price_usd, source FROM whatsapp_conversation_prices WHERE country = 'BR';
ROLLBACK;
EOF
```

Confirmar: 3 colunas novas em `organizations`, constraint com `'quality_degraded'` na lista, 4 linhas de preço inseridas. Só prosseguir pro apply real depois de confirmar visualmente a saída.

- [x] **Step 4: Aplicar de verdade e verificar**

Aplicar via SSH (mesmo padrão de dry-run, sem o `ROLLBACK;` — trocar por `COMMIT;`). Depois, fora de transação, confirmar com uma nova conexão:

```sql
SELECT official_whatsapp_blocked FROM organizations LIMIT 1;
SELECT wamid FROM whatsapp_official_usage_log LIMIT 1;
SELECT count(*) FROM whatsapp_conversation_prices WHERE country = 'BR';
```

- [x] **Step 5: Commit**

```bash
git add supabase/migrations/522_whatsapp_official_quality_cost_gate.sql
git commit -m "feat(whatsapp): kill-switch, pause_reason quality_degraded e wamid pra custo (Bloco E)"
```

---

### Task 2: Reação a mudança de qualidade — notificar e pausar campanhas em RED

**Files:**
- Modify: `supabase/functions/meta-whatsapp-webhook/index.ts` (função `handleAccountUpdate`, hoje só faz o `UPDATE` em `whatsapp_instances` sem reagir ao valor — confirmado por pesquisa desta sessão, região aproximada linhas 251-282, LOCALIZAR PELO CONTEÚDO da função, não só pelo número de linha)
- Test: `supabase/functions/meta-whatsapp-webhook/index.test.ts` (ou o arquivo de teste já existente do Bloco A para este módulo — localizar pelo nome do arquivo real)

**Contexto:** `handleAccountUpdate(supabase, wabaId, value)` já resolve `qualityRating`/`messagingLimitTier` do payload e grava em `whatsapp_instances`. Falta: (a) se a qualidade for `YELLOW`, inserir notificação de aviso; (b) se for `RED`, inserir notificação de erro/destaque E pausar automaticamente as campanhas ativas que usam aquela instância — considerando que campanhas multi-instância (migration 199) não têm `campaigns.whatsapp_instance_id` preenchido, o vínculo real fica em `campaign_instance_configs`.

- [x] **Step 1: Ler a função `handleAccountUpdate` completa e a tabela `campaign_instance_configs`**

Confirmar contra o arquivo real: nome exato da função, como ela resolve `instanceId`/`orgId` (variáveis já existentes na função, reusar em vez de reconsultar). Ler o schema de `campaign_instance_configs` (grep pela migration que a criou, provavelmente na faixa 199-210) pra confirmar as colunas `campaign_id`/`instance_id`.

- [x] **Step 2: Adicionar a reação, dentro da mesma função, depois do UPDATE que já existe**

```typescript
// Depois do bloco que já faz:
//   const { error } = await supabase.from('whatsapp_instances').update(patch).eq('id', instanceId)
//   if (error) { console.error(...); }
// adicionar, ainda dentro de handleAccountUpdate, usando orgId/instanceId já resolvidos acima:

if (qualityRating === 'YELLOW') {
  const { error: notifErr } = await supabase.from('notifications').insert({
    org_id: orgId,
    title: '⚠️ Qualidade do WhatsApp oficial caiu para Média',
    body: 'A Meta sinalizou queda na qualidade do número conectado. Considere reduzir o volume de disparos até a qualidade se recuperar, para evitar suspensão.',
    type: 'warning',
    link: '/configuracoes/conexoes',
    category: 'whatsapp',
  })
  if (notifErr) console.error('[meta-whatsapp-webhook] falha ao notificar qualidade YELLOW:', notifErr.message)
}

if (qualityRating === 'RED') {
  const { error: notifErr } = await supabase.from('notifications').insert({
    org_id: orgId,
    title: '🔴 WhatsApp oficial com qualidade Baixa — campanhas pausadas',
    body: 'A Meta classificou a qualidade deste número como Baixa. Para proteger o número contra suspensão, pausamos automaticamente as campanhas ativas que o utilizam. Revise o conteúdo/volume antes de retomar.',
    type: 'error',
    link: '/configuracoes/conexoes',
    category: 'whatsapp',
  })
  if (notifErr) console.error('[meta-whatsapp-webhook] falha ao notificar qualidade RED:', notifErr.message)

  await pauseCampaignsForDegradedInstance(supabase, instanceId, orgId)
}
```

- [x] **Step 3: Implementar `pauseCampaignsForDegradedInstance`, cobrindo campanha single-instance e multi-instance**

```typescript
async function pauseCampaignsForDegradedInstance(
  supabase: any,
  instanceId: string,
  orgId: string,
): Promise<void> {
  // Campanhas single-instance: vínculo direto em campaigns.whatsapp_instance_id.
  const { data: directCampaigns, error: directErr } = await supabase
    .from('campaigns')
    .select('id')
    .eq('org_id', orgId)
    .eq('whatsapp_instance_id', instanceId)
    .in('status', ['enviando', 'agendada'])

  if (directErr) {
    console.error('[meta-whatsapp-webhook] falha ao buscar campanhas single-instance pra pausar:', directErr.message)
  }

  // Campanhas multi-instância: vínculo via campaign_instance_configs.
  const { data: multiConfigs, error: multiErr } = await supabase
    .from('campaign_instance_configs')
    .select('campaign_id')
    .eq('instance_id', instanceId)

  if (multiErr) {
    console.error('[meta-whatsapp-webhook] falha ao buscar campaign_instance_configs pra pausar:', multiErr.message)
  }

  const multiCampaignIds = (multiConfigs ?? []).map((c: { campaign_id: string }) => c.campaign_id)
  let multiCampaigns: { id: string }[] = []
  if (multiCampaignIds.length > 0) {
    const { data, error } = await supabase
      .from('campaigns')
      .select('id')
      .eq('org_id', orgId)
      .in('id', multiCampaignIds)
      .in('status', ['enviando', 'agendada'])
    if (error) console.error('[meta-whatsapp-webhook] falha ao filtrar campanhas multi-instância pra pausar:', error.message)
    else multiCampaigns = data ?? []
  }

  const allIds = Array.from(new Set([
    ...(directCampaigns ?? []).map((c: { id: string }) => c.id),
    ...multiCampaigns.map((c) => c.id),
  ]))

  if (allIds.length === 0) return

  const { error: pauseErr } = await supabase
    .from('campaigns')
    .update({ status: 'pausada', pause_reason: 'quality_degraded' })
    .in('id', allIds)

  if (pauseErr) {
    console.error('[meta-whatsapp-webhook] falha ao pausar campanhas por qualidade degradada:', pauseErr.message)
  } else {
    console.log(`[meta-whatsapp-webhook] ${allIds.length} campanha(s) pausada(s) por qualidade RED (instância ${instanceId})`)
  }
}
```

- [x] **Step 4: Escrever teste com fake supabase (padrão já usado no arquivo)**

Seguir o padrão de stub já existente no arquivo de teste do Bloco A (`fakeSupabase`) — criar um caso onde `account_update` chega com `quality_rating: 'RED'`, uma campanha `enviando` com `whatsapp_instance_id` direto e outra só vinculada via `campaign_instance_configs`, e confirmar que AMBAS terminam com `status: 'pausada', pause_reason: 'quality_degraded'`, e que 2 notificações NÃO são inseridas (só 1, a de RED — não confundir com o teste de YELLOW, que deve ser um caso separado sem pausar nada).

- [x] **Step 5: Rodar testes, `deno check` contra baseline, commit**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read --permit-no-files supabase/functions/meta-whatsapp-webhook
```

Comparar `deno check` do arquivo modificado contra baseline via `git stash`/`git stash pop` (`grep -c '\[ERROR\]'`).

```bash
git add supabase/functions/meta-whatsapp-webhook/
git commit -m "feat(whatsapp): notifica e pausa campanhas em queda de qualidade (Bloco E)"
```

---

### Task 3: Metering de custo real — gravar `whatsapp_official_usage_log`

**Files:**
- Create: `supabase/functions/_shared/whatsapp/usage-log.ts`
- Create: `supabase/functions/_shared/whatsapp/usage-log.test.ts`
- Modify: `supabase/functions/meta-whatsapp-webhook/index.ts` (função de tratamento de `statuses[]`, já existente do Bloco A/Task 10 — provavelmente `handleStatuses`, LOCALIZAR PELO CONTEÚDO)

**Contexto:** o webhook de status (`value.statuses[]`) já é tratado desde o Bloco A pra atualizar `delivered_at`/`read_at`/`failed`. Cada item de `statuses[]` que tiver `billable: true` no bloco `pricing` representa uma mensagem cobrada pela Meta e precisa virar uma linha em `whatsapp_official_usage_log`, com o preço resolvido via `whatsapp_conversation_prices` (país fixo `'BR'` — 100% do público do DizPara é brasileiro, YAGNI resolver outro país agora).

- [x] **Step 1: Ler a função de tratamento de `statuses[]` completa no webhook**

Confirmar contra o arquivo real onde cada item de `st` (status individual) é processado, e que campos já estão disponíveis ali (`instanceId`, `orgId`, `st.id` = wamid, `st.pricing`).

- [x] **Step 2: Criar `_shared/whatsapp/usage-log.ts`**

```typescript
// Metering de custo do canal WhatsApp oficial (Bloco E). A Meta cobra por
// MENSAGEM ENTREGUE desde jul/2025 (modelo PMP) -- não mais por conversa. O
// payload de status nunca traz o valor em dinheiro, só billable/category;
// o preço vem da nossa própria tabela de referência (whatsapp_conversation_prices,
// hoje só com linhas pra 'BR' -- ver plano do Bloco E pra fonte dos valores).

export interface MetaStatusPricing {
  billable?: boolean
  pricing_model?: string
  category?: string
}

interface LogUsageParams {
  supabase: any
  orgId: string
  instanceId: string
  wamid: string
  pricing: MetaStatusPricing | undefined
}

const DEFAULT_COUNTRY = 'BR'

export async function logOfficialWhatsAppUsage(params: LogUsageParams): Promise<void> {
  const { supabase, orgId, instanceId, wamid, pricing } = params
  if (!pricing || pricing.billable !== true || !pricing.category) return

  const category = pricing.category.toUpperCase()
  const priceUsd = await resolvePriceUsd(supabase, DEFAULT_COUNTRY, category)

  const { error } = await supabase.from('whatsapp_official_usage_log').insert({
    org_id: orgId,
    instance_id: instanceId,
    wamid,
    category,
    country: DEFAULT_COUNTRY,
    cost_usd: priceUsd ?? 0,
    billable: true,
  })

  // Unique violation em wamid = reentrega de webhook, não é erro real.
  if (error && !String(error.message ?? '').includes('duplicate key')) {
    console.error('[usage-log] falha ao gravar uso do WhatsApp oficial:', error.message)
  }
}

async function resolvePriceUsd(supabase: any, country: string, category: string): Promise<number | null> {
  const { data, error } = await supabase
    .from('whatsapp_conversation_prices')
    .select('price_usd')
    .eq('country', country)
    .eq('category', category)
    .lte('effective_from', new Date().toISOString().slice(0, 10))
    .order('effective_from', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (error) {
    console.error('[usage-log] falha ao resolver preço de referência:', error.message)
    return null
  }
  return data?.price_usd ?? null
}
```

- [x] **Step 3: Escrever teste com fake supabase**

```typescript
import { assertEquals } from 'https://deno.land/std/testing/asserts.ts'
import { logOfficialWhatsAppUsage } from './usage-log.ts'

Deno.test('logOfficialWhatsAppUsage — grava linha quando billable=true e category presente', async () => {
  const inserted: Record<string, unknown>[] = []
  const fakeSupabase = {
    from(table: string) {
      if (table === 'whatsapp_official_usage_log') {
        return { insert: (row: Record<string, unknown>) => { inserted.push(row); return Promise.resolve({ error: null }) } }
      }
      if (table === 'whatsapp_conversation_prices') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                lte: () => ({
                  order: () => ({
                    limit: () => ({
                      maybeSingle: () => Promise.resolve({ data: { price_usd: 0.0625 }, error: null }),
                    }),
                  }),
                }),
              }),
            }),
          }),
        }
      }
      throw new Error(`tabela inesperada: ${table}`)
    },
  }

  await logOfficialWhatsAppUsage({
    supabase: fakeSupabase,
    orgId: 'org-1',
    instanceId: 'inst-1',
    wamid: 'wamid-1',
    pricing: { billable: true, pricing_model: 'PMP', category: 'marketing' },
  })

  assertEquals(inserted.length, 1)
  assertEquals(inserted[0].category, 'MARKETING')
  assertEquals(inserted[0].cost_usd, 0.0625)
})

Deno.test('logOfficialWhatsAppUsage — não grava nada quando billable=false', async () => {
  let called = false
  const fakeSupabase = { from() { called = true; return {} } }
  await logOfficialWhatsAppUsage({
    supabase: fakeSupabase,
    orgId: 'org-1',
    instanceId: 'inst-1',
    wamid: 'wamid-1',
    pricing: { billable: false, pricing_model: 'PMP', category: 'utility' },
  })
  assertEquals(called, false)
})
```

- [x] **Step 4: Integrar no tratamento de `statuses[]` do webhook**

Dentro do loop que já processa cada `st` de `value.statuses[]` (localizar pelo conteúdo — já grava `delivered_at`/`read_at` hoje), adicionar, de forma fire-and-forget (não bloquear o processamento do resto do batch se o metering falhar):

```typescript
if (st.pricing) {
  logOfficialWhatsAppUsage({
    supabase,
    orgId,
    instanceId,
    wamid: st.id,
    pricing: st.pricing,
  }).catch((e: unknown) => console.error('[meta-whatsapp-webhook] logOfficialWhatsAppUsage falhou:', e))
}
```

Adicionar o import no topo do arquivo: `import { logOfficialWhatsAppUsage } from '../_shared/whatsapp/usage-log.ts'`.

- [x] **Step 5: Rodar testes, `deno check`, commit**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read --permit-no-files supabase/functions/_shared/whatsapp supabase/functions/meta-whatsapp-webhook
git add supabase/functions/_shared/whatsapp/usage-log.ts supabase/functions/_shared/whatsapp/usage-log.test.ts supabase/functions/meta-whatsapp-webhook/
git commit -m "feat(whatsapp): grava custo real por mensagem em whatsapp_official_usage_log (Bloco E)"
```

---

### Task 4: Gate de plano — `canUseOfficialWhatsApp`

**Files:**
- Modify: `src/shared/lib/planFeatures.ts`
- Modify: `supabase/functions/meta-embedded-signup-callback/index.ts` (região linha ~91-95, já citada no research: comentário próprio confirma que o gate de plano está pendente)
- Modify: `src/features/settings/Connections.tsx` (botão "Conectar WhatsApp Oficial (beta)")
- Test: `src/shared/lib/planFeatures.test.ts` (ou criar se não existir)

**Decisão de produto necessária antes de codar**: quais planos têm direito ao canal oficial? Seguindo o espírito do resto do sistema (feature mais avançada/cara reservada a planos superiores, mesmo padrão de `canUseAiQualify` que é `pro`+`business` apenas — confirmar contra a matriz real lida no Step 1), a Fase E adota: **`pro` e `business`** têm acesso; `basico` e `inicial` não. Esta é uma decisão de escopo do controller (autorizado pelo usuário a decidir limites de plano de forma autônoma, espelhando tiers já existentes — mesmo precedente já usado nesta sessão pra outros limites). Se o usuário discordar depois, é uma troca de 2 valores booleanos numa linha da matriz, não um redesenho.

- [x] **Step 1: Ler `planFeatures.ts` inteiro e confirmar a matriz + `canUseAiQualify` exatos**

- [x] **Step 2: Adicionar a linha na matriz e a função**

```typescript
// Dentro do array PLAN_FEATURE_MATRIX, seguindo a forma exata das linhas existentes:
{ label: 'WhatsApp API Oficial (Meta Cloud API)', basico: false, inicial: false, pro: true, business: true },
```

```typescript
// Bloco E (2026-09-20): canal oficial é reservado a Pro/Business -- mesmo
// padrão de canUseAiQualify, ver planFeatures.ts para a decisão completa.
export function canUseOfficialWhatsApp(plan: Plan): boolean {
  return PLAN_FEATURE_MATRIX.find(r => r.label === 'WhatsApp API Oficial (Meta Cloud API)')?.[plan] === true
}
```

- [x] **Step 3: Teste unitário**

Confirmar o framework de teste real do frontend antes de escrever (grep por `describe(`/`test(`/`it(` em outro arquivo `.test.ts` de `src/shared/lib/` pra copiar a sintaxe exata — provavelmente Vitest com `describe`/`it`/`expect`):

```typescript
import { describe, it, expect } from 'vitest'
import { canUseOfficialWhatsApp } from './planFeatures'

describe('canUseOfficialWhatsApp', () => {
  it('retorna true só para pro e business', () => {
    expect(canUseOfficialWhatsApp('basico')).toBe(false)
    expect(canUseOfficialWhatsApp('inicial')).toBe(false)
    expect(canUseOfficialWhatsApp('pro')).toBe(true)
    expect(canUseOfficialWhatsApp('business')).toBe(true)
  })
})
```

- [x] **Step 4: Enforcement no backend — `meta-embedded-signup-callback/index.ts`**

Logo depois do bloco existente (`requireActiveSubscription`, região ~91-95):

```typescript
// Bloco E: canal oficial reservado a planos Pro/Business.
if (!canUseOfficialWhatsApp(org.plan)) {
  return jsonResponse({ error: 'Seu plano não inclui o WhatsApp API Oficial. Faça upgrade para Pro ou Business.' }, 403)
}
```

Antes de importar `canUseOfficialWhatsApp` de `src/shared/lib/planFeatures.ts` do lado da Edge Function, confirmar se já existe algum precedente de Edge Function importando algo de `src/shared/` (grep por `from '../../../src/shared` ou equivalente em `supabase/functions/`) — se não houver esse precedente (Deno normalmente não importa árvore do frontend Vite), criar em vez disso uma cópia mínima server-side do helper (só a função + a decisão pro/business, sem reimportar a matriz inteira) em `supabase/functions/_shared/plan-features.ts`, documentando no comentário que espelha `src/shared/lib/planFeatures.ts` e que os dois precisam ser mantidos em sync manualmente (mesma classe de duplicação já documentada no CLAUDE.md pra preço de plano — aceitável por ser um valor booleano simples, não repetir o erro de duplicar dado que muda com frequência).

- [x] **Step 5: Esconder/desabilitar o botão no frontend**

Em `Connections.tsx`, no botão "Conectar WhatsApp Oficial (beta)", adicionar checagem com `canUseOfficialWhatsApp(org.plan)` (mesmo padrão de uso de `canUseAiQualify` em `LeadDetailModal` — confirmar a forma exata de acesso ao plano da org já usada no arquivo, provavelmente via um hook/contexto já existente) — se `false`, mostrar o botão desabilitado com tooltip "Disponível nos planos Pro e Business" em vez de escondê-lo por completo (mais amigável, mesma UX de outros gates de plano no sistema — confirmar padrão existente antes de decidir esconder vs desabilitar).

- [x] **Step 6: Rodar `pnpm build`, `deno check` do arquivo modificado contra baseline, commit**

```bash
pnpm build
git add src/shared/lib/planFeatures.ts src/features/settings/Connections.tsx supabase/functions/meta-embedded-signup-callback/
git commit -m "feat(whatsapp): gate de plano Pro/Business pro canal oficial (Bloco E)"
```

---

### Task 5: Kill-switch administrativo + helper de elegibilidade compartilhado

**Files:**
- Modify: `supabase/functions/admin-actions/index.ts` (nova ação, ao lado de `suspendOrg`/`unsuspendOrg`)
- Create: `supabase/functions/_shared/whatsapp/eligibility.ts`
- Create: `supabase/functions/_shared/whatsapp/eligibility.test.ts`
- Modify: `src/features/admin/AdminOrgDetail.tsx` (ou o arquivo real da tela de detalhe de org no superadmin — confirmar nome exato, provavelmente já tem os botões de suspender/reativar)

**Contexto:** o kill-switch (`organizations.official_whatsapp_blocked`, criado na Task 1) precisa de uma ação administrativa pra ligar/desligar, e um helper único que os 3 motores de envio (Task 6) usam pra decidir "esta org pode enviar pelo canal oficial agora?" — combinando kill-switch E gate de plano (Task 4) num só lugar, pra não duplicar a lógica em 3 arquivos.

- [x] **Step 1: Ler `suspendOrg`/`unsuspendOrg` em `admin-actions/index.ts` inteiros (região ~550-634, já citada no research) pra replicar o padrão de auth/auditoria**

- [x] **Step 2: Criar `_shared/whatsapp/eligibility.ts`**

```typescript
// Elegibilidade pra envio via canal oficial (Bloco E): combina kill-switch
// administrativo (organizations.official_whatsapp_blocked) e gate de plano
// (Pro/Business). Usado pelos 3 motores de envio antes de qualquer chamada
// via provider=meta_official -- ver Task 6 do plano do Bloco E.

export interface OfficialWhatsAppEligibility {
  eligible: boolean
  reason?: 'org_blocked' | 'plan_ineligible'
}

const ELIGIBLE_PLANS = new Set(['pro', 'business'])

export async function checkOfficialWhatsAppEligibility(
  supabase: any,
  orgId: string,
): Promise<OfficialWhatsAppEligibility> {
  const { data: org, error } = await supabase
    .from('organizations')
    .select('plan, official_whatsapp_blocked')
    .eq('id', orgId)
    .maybeSingle()

  // Fail-open: erro de leitura não deve travar o motor de envio inteiro por
  // uma falha transitória de rede/DB -- mesmo espírito do isWithin24hWindow
  // do Bloco C (ver CLAUDE.md, lição de fail-open vs fail-closed).
  if (error || !org) {
    console.error('[eligibility] falha ao verificar elegibilidade do canal oficial (fail-open):', error?.message)
    return { eligible: true }
  }

  if (org.official_whatsapp_blocked === true) {
    return { eligible: false, reason: 'org_blocked' }
  }
  if (!ELIGIBLE_PLANS.has(org.plan)) {
    return { eligible: false, reason: 'plan_ineligible' }
  }
  return { eligible: true }
}
```

- [x] **Step 3: Teste unitário cobrindo os 3 casos (bloqueado, plano inelegível, elegível) + fail-open**

```typescript
import { assertEquals } from 'https://deno.land/std/testing/asserts.ts'
import { checkOfficialWhatsAppEligibility } from './eligibility.ts'

function fakeSupabaseOrg(org: { plan: string; official_whatsapp_blocked: boolean } | null, err = false) {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve(err ? { data: null, error: { message: 'boom' } } : { data: org, error: null }),
        }),
      }),
    }),
  }
}

Deno.test('checkOfficialWhatsAppEligibility — bloqueado pelo kill-switch', async () => {
  const r = await checkOfficialWhatsAppEligibility(fakeSupabaseOrg({ plan: 'business', official_whatsapp_blocked: true }), 'org-1')
  assertEquals(r, { eligible: false, reason: 'org_blocked' })
})

Deno.test('checkOfficialWhatsAppEligibility — plano sem direito', async () => {
  const r = await checkOfficialWhatsAppEligibility(fakeSupabaseOrg({ plan: 'basico', official_whatsapp_blocked: false }), 'org-1')
  assertEquals(r, { eligible: false, reason: 'plan_ineligible' })
})

Deno.test('checkOfficialWhatsAppEligibility — elegível', async () => {
  const r = await checkOfficialWhatsAppEligibility(fakeSupabaseOrg({ plan: 'pro', official_whatsapp_blocked: false }), 'org-1')
  assertEquals(r, { eligible: true })
})

Deno.test('checkOfficialWhatsAppEligibility — fail-open em erro de query', async () => {
  const r = await checkOfficialWhatsAppEligibility(fakeSupabaseOrg(null, true), 'org-1')
  assertEquals(r.eligible, true)
})
```

- [x] **Step 4: Adicionar ação `setOfficialWhatsAppBlocked` em `admin-actions/index.ts`**

Seguir exatamente o esqueleto de auth/roteamento que `suspendOrg` já usa (checagem de platform admin, `auditLog`, resposta padrão). Corpo da ação:

```typescript
async function setOfficialWhatsAppBlocked(ctx: AdminActionContext, orgId: string, blocked: boolean, reason: string | null) {
  const { data: before } = await ctx.adminClient
    .from('organizations')
    .select('official_whatsapp_blocked, official_whatsapp_blocked_reason')
    .eq('id', orgId)
    .maybeSingle()

  const { error } = await ctx.adminClient
    .from('organizations')
    .update({
      official_whatsapp_blocked: blocked,
      official_whatsapp_blocked_reason: blocked ? reason : null,
      official_whatsapp_blocked_at: blocked ? new Date().toISOString() : null,
    })
    .eq('id', orgId)

  if (error) return jsonResponse({ error: error.message }, 500)

  const auditId = await auditLog(ctx, {
    action: blocked ? 'block_official_whatsapp' : 'unblock_official_whatsapp',
    org_id: orgId,
    before,
    after: { official_whatsapp_blocked: blocked, official_whatsapp_blocked_reason: reason },
  })

  return jsonResponse({ ok: true, audit_id: auditId })
}
```

(Adaptar nomes exatos de `AdminActionContext`/`auditLog`/`jsonResponse` pro que já existe no arquivo real — copiar a assinatura usada por `suspendOrg`, não inventar uma nova.)

- [x] **Step 5: Adicionar o roteamento da nova ação no switch/dispatcher existente do arquivo** (mesmo padrão de `case 'suspend_org':` já presente)

- [x] **Step 6: Botão no frontend admin**

Em `AdminOrgDetail.tsx` (ou nome real do arquivo), ao lado dos botões de suspender/reativar org, adicionar toggle "Bloquear WhatsApp Oficial" com confirmação (mesmo padrão de confirmação usado pro botão de suspender, provavelmente um modal ou `window.confirm` — seguir o que já existe).

- [x] **Step 7: Testes, `deno check`, `pnpm build`, commit**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read --permit-no-files supabase/functions/_shared/whatsapp supabase/functions/admin-actions
pnpm build
git add supabase/functions/_shared/whatsapp/eligibility.ts supabase/functions/_shared/whatsapp/eligibility.test.ts supabase/functions/admin-actions/ src/features/admin/
git commit -m "feat(whatsapp): kill-switch administrativo + helper de elegibilidade (Bloco E)"
```

---

### Task 6: Aplicar a elegibilidade + freio de qualidade RED nos 3 motores de envio

**Files:**
- Modify: `supabase/functions/_shared/whatsapp-send-guard.ts` (região linha ~56-60, bypass total pra `meta_official`)
- Modify: `supabase/functions/send-whatsapp/index.ts` (2 pontos: flags `isMetaOfficialLegacy`/`isMetaOfficialInst`, ~linhas 546 e 985, LOCALIZAR PELO CONTEÚDO)

**Contexto:** hoje o canal oficial tem bypass TOTAL do guard anti-ban em 3 pontos (confirmado no research desta sessão). Este passo não remove o bypass de aquecimento/warmup (ele é correto — a Meta não tem esse conceito), mas ADICIONA duas checagens novas antes do bypass: (1) elegibilidade (Task 5 — kill-switch + plano, cobre downgrade automaticamente porque é checado a cada envio, não só na conexão), (2) qualidade `RED` (bloqueia envio novo enquanto a instância estiver degradada, redundante com a pausa de campanha da Task 2 mas cobre `trigger-processor`/`flow-processor`, que não são campanhas e não seriam pausados por aquele mecanismo).

- [x] **Step 1: Ler `whatsapp-send-guard.ts` inteiro (já lido no research, 118 linhas) e confirmar a assinatura de `checkWhatsAppSendGuard`**

- [x] **Step 2: Modificar o bypass em `whatsapp-send-guard.ts`**

Substituir o bypass incondicional:
```typescript
if (instance.provider === 'meta_official') return { blocked: false }
```
por (usando o helper novo da Task 5 — `orgId` já é parâmetro da função `checkWhatsAppSendGuard`, confirmar contra a assinatura real):
```typescript
if (instance.provider === 'meta_official') {
  if (instance.quality_rating === 'RED') {
    return { blocked: true, reason: 'meta_quality_red' }
  }
  const eligibility = await checkOfficialWhatsAppEligibility(supabase, orgId)
  if (!eligibility.eligible) {
    return { blocked: true, reason: eligibility.reason === 'org_blocked' ? 'meta_org_blocked' : 'meta_plan_ineligible' }
  }
  return { blocked: false }
}
```

Adicionar import: `import { checkOfficialWhatsAppEligibility } from './whatsapp/eligibility.ts'` (ajustar caminho relativo real). Confirmar que o tipo `WhatsAppGuardInstance` já inclui `quality_rating` — se não incluir, adicionar o campo ao tipo e ao SELECT que monta esse objeto nos 2 callers (`trigger-processor`, `flow-processor`).

**Atualizar também o comentário desatualizado** citado no research (linhas 56-59, que diz "campo ainda não populado por nenhum código" — isso ficou errado desde o Bloco A).

- [x] **Step 3: Atualizar o teste dedicado que hoje espera bypass total**

O teste `checkWhatsAppSendGuard — provider meta_official: bypass total, sem chamar nenhuma RPC` (citado no research, `whatsapp-send-guard.test.ts:44`) precisa ser dividido em 3 casos: qualidade RED bloqueia, elegibilidade negativa bloqueia, caso normal (qualidade não-RED + elegível) segue sem chamar RPC de aquecimento/warmup (mantendo a garantia original de que o caminho feliz do `meta_official` não paga o custo de RPCs de aquecimento).

- [x] **Step 4: Aplicar a mesma checagem inline em `send-whatsapp/index.ts` (2 call sites)**

Nos dois pontos onde `isMetaOfficialLegacy`/`isMetaOfficialInst` já pulam a lógica de aquecimento própria do arquivo (LOCALIZAR PELO CONTEÚDO — os nomes exatos das flags), adicionar, antes de decidir enviar por aquele destinatário/lote:

```typescript
if (isMetaOfficialInst && instance.quality_rating === 'RED') {
  // não tenta enviar -- a campanha já deveria estar pausada pela Task 2,
  // isto é defesa em profundidade contra corrida (cron pegando a campanha
  // antes do UPDATE de pausa terminar).
  recipientError = { kind: 'meta_quality_red', message: 'Instância com qualidade Baixa na Meta' }
  continue // ou o equivalente ao fluxo de erro por destinatário já usado no arquivo -- CONFIRMAR o padrão real de "pular este destinatário com erro" usado nas outras checagens do mesmo arquivo, não inventar um novo
}
```

Repetir a checagem equivalente para o segundo call site (modo legado). Confirmar contra o código real qual é a variável de instância disponível em cada ponto (`instance`/`inst`/nome real) e o padrão real de "marcar erro e pular pro próximo destinatário" já usado nas checagens vizinhas (ex.: LGPD opt-out, guard `pode_contatar`) — reusar a MESMA forma, não inventar uma nova.

Adicionar `'meta_quality_red'` como um `error_kind` novo em `_shared/send-errors.ts` (mensagem amigável: `'Instância com qualidade Baixa na Meta'`) e em `_shared/retry-policy.ts` como não-retryável (mesmo tratamento de `outside_24h_window`/`billing_not_configured` — não adianta retentar, a instância continua RED).

- [x] **Step 5: `deno check` de TODOS os arquivos modificados contra baseline (`git stash`/`git stash pop`), suíte completa de testes**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --allow-read --permit-no-files supabase/functions
```

Esperado: todos os testes passam, incluindo os já existentes de `trigger-processor`/`flow-processor`/`send-whatsapp` (nenhuma regressão no caminho Evolution — os 2 checks novos só entram no branch `if (instance.provider === 'meta_official')`).

- [x] **Step 6: Commit**

```bash
git add supabase/functions/_shared/whatsapp-send-guard.ts supabase/functions/_shared/whatsapp-send-guard.test.ts supabase/functions/send-whatsapp/index.ts supabase/functions/_shared/send-errors.ts supabase/functions/_shared/retry-policy.ts
git commit -m "feat(whatsapp): bloqueia envio oficial em qualidade RED ou elegibilidade negativa (Bloco E)"
```

---

### Task 7: Deploy em produção e verificação ao vivo

> **PARAR aqui e pedir confirmação explícita do usuário antes de prosseguir com qualquer coisa deste Task.** Só prosseguir após "pode"/"sim"/equivalente nesta conversa.

**Files:** nenhum arquivo novo — só deploy dos já modificados nas Tasks 1-6.

- [x] **Step 1: Aguardar confirmação explícita do usuário**

- [x] **Step 2: Aplicar a migration 522 em produção** (dry-run já feito na Task 1 — reconfirmar dry-run se muito tempo tiver passado desde então, aplicar de verdade em seguida)

- [x] **Step 3: Deploy das Edge Functions modificadas via script Python/paramiko** (padrão já estabelecido nesta sessão): `meta-whatsapp-webhook`, `send-whatsapp`, `trigger-processor`, `flow-processor`, `meta-embedded-signup-callback`, `admin-actions`, e todo `_shared/whatsapp/*` e `_shared/whatsapp-send-guard.ts`/`_shared/send-errors.ts`/`_shared/retry-policy.ts` importados por eles (checklist do CLAUDE.md: comparar `md5sum` de TODOS os `_shared/` importados, não só o `index.ts` de cada função).

- [x] **Step 4: Boot-health-check de cada função redeployada** (curl esperando 401/400/403, nunca 500).

- [x] **Step 5: Deploy do frontend** (novo `canUseOfficialWhatsApp` no botão de Conexões + botão de kill-switch no admin) — confirmar `git push` feito antes de disparar o build do Easypanel, verificar por STRING LITERAL real no chunk publicado (não só hash do `index-*.js`).

- [x] **Step 6: Verificação ao vivo na org "DizPara Admin" (`1ebf2337-4e4e-4180-839b-3da2a7218f77`)**

- Confirmar que a org tem `plan` elegível (`pro`/`business`) — se não tiver, ajustar manualmente só pra este teste e reverter depois, ou testar o bloqueio de plano com uma org de plano inferior primeiro.
- Testar o kill-switch: ativar `official_whatsapp_blocked` via UI do admin, confirmar que uma tentativa de envio (trigger-processor ou send-whatsapp) retorna bloqueio com `reason: 'org_blocked'`/`meta_org_blocked`, depois desativar e confirmar que volta a funcionar.
- Simular `account_update` com `quality_rating: 'RED'` (não é possível forçar isso via API real sem a Meta realmente degradar o número — usar um INSERT/UPDATE direto de teste dentro de uma transação `BEGIN;`/`ROLLBACK;`, OU chamar a função `handleAccountUpdate` isoladamente via teste unitário já escrito na Task 2 como evidência, já que a Task 2 já tem cobertura de teste automatizado real para este caminho — não é necessário reproduzir contra produção real, distinto de outros Blocos onde só o teste ao vivo pega bugs, porque aqui a lógica não depende de nenhuma peculiaridade da API real da Meta, só do nosso próprio banco).
- Confirmar que uma mensagem real entregue no teste de fumaça gera 1 linha em `whatsapp_official_usage_log` com `cost_usd` preenchido (`SELECT * FROM whatsapp_official_usage_log ORDER BY created_at DESC LIMIT 5`).

- [x] **Step 7: Atualizar `~/.claude/plans/eventual-toasting-diffie.md` (Bloco E) e este plano com STATUS: CONCLUÍDO, documentando achados reais do teste ao vivo**

- [x] **Step 8: Atualizar CLAUDE.md/README.md/.env.example se algum comportamento novo precisar ficar registrado** (kill-switch administrativo, gate de plano, modelo de cobrança PMP vs CBP — este último é um achado real que vale a pena documentar no CLAUDE.md como armadilha, mesmo padrão das outras armadilhas já lá).

- [x] **Step 9: Commit final**

```bash
git add -A
git commit -m "docs: marca Bloco E (qualidade + custo) como concluido"
```

---

## Notas para quem for executar

- Todas as tasks seguem o padrão já estabelecido nesta sessão para Blocos A/B/C: `deno check` sempre comparado contra baseline via `git stash`, suíte de testes completa esperando 0 falhas novas, revisão de spec-compliance + qualidade/segurança (usar `security-reviewer` pras Tasks 1, 5, 6 — tocam kill-switch administrativo e enforcement de segurança; `typescript-reviewer` pras Tasks 3, 4 — módulos mais isolados).
- Idioma: português brasileiro em código, comentários e commits. Atribuição: `Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>`.
- Nenhum "Localize"/trecho de código deste plano deve ser colado cegamente — confirmar contra o arquivo real no momento de implementar, reportando qualquer divergência em vez de adivinhar (mesma disciplina já usada nos Blocos A/B/C).
- Task 7 é a única com deploy real e exige confirmação explícita do usuário antes de prosseguir — não pular essa pausa.
