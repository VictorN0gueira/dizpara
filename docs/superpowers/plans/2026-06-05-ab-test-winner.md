# A/B Test com Seleção Automática de Vencedor — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Completar o sistema de A/B testing existente (colunas já no banco) adicionando: configuração de % de amostra e horas para avaliação no CampaignCreateModal, distribuição automática de variantes no send-email, seleção automática do vencedor via pg_cron após N horas, e visualização dos resultados no CampaignDetail.

**Architecture:** O banco já tem `body_variants (jsonb[])` e `ab_winner_variant (int)`. Adicionar `ab_test_sample_pct (int default 20)`, `ab_test_eval_hours (int default 24)` e `ab_winner_selected_at (timestamp)`. O `send-email` distribui os primeiros `ab_test_sample_pct %` dos recipients igualmente entre as variantes. Uma função RPC `evaluate_ab_winner(campaign_id)` é chamada pelo pg_cron (ou pelo próprio `send-email` ao detectar que o sample foi concluído + `ab_test_eval_hours` se passaram). O vencedor é a variante com maior open_rate (email) — medido por `status IN ('abriu', 'clicou')` dos campaign_recipients.

**Tech Stack:** PostgreSQL (RPC), pg_cron, Deno Edge Function (send-email modificado), React frontend.

---

## Arquivos

- **Criar:** `supabase/migrations/120_ab_test_auto.sql` — novas colunas + RPC de avaliação
- **Modificar:** `supabase/functions/send-email/index.ts` — distribuição de variantes + trigger de avaliação
- **Modificar:** `src/components/features/campaigns/CampaignCreateModal.tsx` — config de A/B no step Mensagem
- **Modificar:** `src/pages/CampaignDetail.tsx` — exibir resultados A/B e badge do vencedor

---

## Task 1: Migração — novas colunas e RPC de avaliação

**Files:** `supabase/migrations/120_ab_test_auto.sql`

- [ ] **Step 1: Criar a migração**

Conteúdo de `supabase/migrations/120_ab_test_auto.sql`:

```sql
-- Novas colunas para configuração do A/B test automático
ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS ab_test_sample_pct   integer NOT NULL DEFAULT 20
                                                CHECK (ab_test_sample_pct BETWEEN 10 AND 50),
  ADD COLUMN IF NOT EXISTS ab_test_eval_hours   integer NOT NULL DEFAULT 24
                                                CHECK (ab_test_eval_hours BETWEEN 1 AND 168),
  ADD COLUMN IF NOT EXISTS ab_winner_selected_at timestamptz;

COMMENT ON COLUMN campaigns.ab_test_sample_pct   IS 'Porcentagem do público usado para testar variantes (10-50%)';
COMMENT ON COLUMN campaigns.ab_test_eval_hours   IS 'Horas após conclusão da amostra para selecionar vencedor (1-168h)';
COMMENT ON COLUMN campaigns.ab_winner_selected_at IS 'Quando o vencedor foi selecionado automaticamente';

-- RPC para selecionar o vencedor do A/B test
-- Calcula taxa de engajamento (abriu + clicou) por variante e seta ab_winner_variant
CREATE OR REPLACE FUNCTION evaluate_ab_winner(p_campaign_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_campaign campaigns%ROWTYPE;
  v_variant_count integer;
  v_best_variant integer := 0;
  v_best_rate float := -1;
  v_variant_stats jsonb := '[]'::jsonb;
  v_row record;
BEGIN
  SELECT * INTO v_campaign FROM campaigns WHERE id = p_campaign_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Campaign not found');
  END IF;

  -- Só avaliar se tem variantes e ainda não foi avaliado
  IF v_campaign.body_variants IS NULL OR jsonb_array_length(v_campaign.body_variants) < 2 THEN
    RETURN jsonb_build_object('error', 'No variants to evaluate');
  END IF;

  IF v_campaign.ab_winner_selected_at IS NOT NULL THEN
    RETURN jsonb_build_object('already_evaluated', true, 'winner', v_campaign.ab_winner_variant);
  END IF;

  v_variant_count := jsonb_array_length(v_campaign.body_variants);

  -- Calcular stats por variante
  FOR v_row IN
    SELECT
      variant_index,
      COUNT(*) FILTER (WHERE status IN ('enviado', 'abriu', 'clicou')) AS sent,
      COUNT(*) FILTER (WHERE status IN ('abriu', 'clicou')) AS engaged
    FROM campaign_recipients
    WHERE campaign_id = p_campaign_id
      AND variant_index IS NOT NULL
      AND status NOT IN ('pendente', 'processando', 'falhou')
    GROUP BY variant_index
    ORDER BY variant_index
  LOOP
    DECLARE
      v_rate float := CASE WHEN v_row.sent > 0 THEN v_row.engaged::float / v_row.sent ELSE 0 END;
    BEGIN
      v_variant_stats := v_variant_stats || jsonb_build_object(
        'variant', v_row.variant_index,
        'sent', v_row.sent,
        'engaged', v_row.engaged,
        'rate', round(v_rate::numeric, 4)
      );

      IF v_rate > v_best_rate THEN
        v_best_rate := v_rate;
        v_best_variant := v_row.variant_index;
      END IF;
    END;
  END LOOP;

  -- Atualizar campanha com o vencedor
  UPDATE campaigns
  SET
    ab_winner_variant       = v_best_variant,
    ab_winner_selected_at   = now()
  WHERE id = p_campaign_id;

  RETURN jsonb_build_object(
    'winner', v_best_variant,
    'rate', v_best_rate,
    'stats', v_variant_stats
  );
END;
$$;

-- Cron para avaliar vencedores pendentes a cada hora
SELECT cron.schedule(
  'evaluate-ab-winners',
  '0 * * * *',
  $$
    SELECT evaluate_ab_winner(id)
    FROM campaigns
    WHERE
      body_variants IS NOT NULL
      AND jsonb_array_length(body_variants) >= 2
      AND ab_winner_selected_at IS NULL
      AND ab_winner_variant IS NULL
      AND started_at IS NOT NULL
      AND started_at + (ab_test_eval_hours || ' hours')::interval <= now()
      AND status IN ('enviando', 'pausada', 'concluida');
  $$
)
ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule;
```

- [ ] **Step 2: Commit da migração**

```bash
git add supabase/migrations/120_ab_test_auto.sql
git commit -m "db: colunas ab_test_sample_pct/eval_hours + RPC evaluate_ab_winner + cron"
```

---

## Task 2: Modificar send-email para distribuir variantes

**Files:** `supabase/functions/send-email/index.ts`

- [ ] **Step 1: Ler o arquivo send-email para entender a estrutura**

```bash
head -100 supabase/functions/send-email/index.ts
```

- [ ] **Step 2: Localizar onde `variant_index` é atribuído aos recipients**

```bash
grep -n "variant_index\|body_variants\|ab_winner" supabase/functions/send-email/index.ts
```

- [ ] **Step 3: Adicionar lógica de distribuição de variantes**

No trecho onde os recipients são processados e `variant_index` é atribuído, modificar para:

```typescript
// Calcular distribuição de variantes (A/B test)
function getVariantForRecipient(
  recipientIndex: number,   // posição global deste recipient na campanha
  totalRecipients: number,
  variants: unknown[] | null,
  samplePct: number,        // ex: 20 → primeiros 20% testam variantes
  winnerVariant: number | null,
): number {
  if (!variants || variants.length < 2) return 0

  const sampleSize = Math.ceil(totalRecipients * (samplePct / 100))

  // Se winner já foi selecionado → todos os restantes usam o vencedor
  if (winnerVariant !== null && recipientIndex >= sampleSize) {
    return winnerVariant
  }

  // Dentro do sample → distribuir ciclicamente entre variantes
  if (recipientIndex < sampleSize) {
    return recipientIndex % variants.length
  }

  // Fora do sample, sem winner ainda → usar variante 0 como fallback
  return 0
}
```

Usar a função ao processar cada recipient, passando:
- `recipientIndex`: a posição global (total de já processados)
- `totalRecipients`: `campaign.total_recipients`
- `variants`: `campaign.body_variants`
- `samplePct`: `campaign.ab_test_sample_pct ?? 20`
- `winnerVariant`: `campaign.ab_winner_variant ?? null`

- [ ] **Step 4: Commit da mudança no send-email**

```bash
git add supabase/functions/send-email/index.ts
git commit -m "feat(ab-test): distribuir variantes automaticamente baseado em ab_test_sample_pct"
```

---

## Task 3: UI no CampaignCreateModal

**Files:** `src/components/features/campaigns/CampaignCreateModal.tsx`

- [ ] **Step 1: Ler a seção de A/B test atual no modal**

```bash
grep -n "body_variants\|variant\|A/B\|ab_" src/components/features/campaigns/CampaignCreateModal.tsx | head -20
```

- [ ] **Step 2: Adicionar campos de configuração A/B no step Mensagem**

Localizar onde `body_variants` é configurado e adicionar os campos de A/B test logo abaixo:

```tsx
{/* A/B Test — configuração automática */}
{bodyVariants.length >= 2 && (
  <div className="mt-4 p-4 rounded-xl border border-dashed border-purple-500/30 bg-purple-500/5 space-y-3">
    <div className="flex items-center gap-2">
      <span className="text-xs font-bold text-purple-600 dark:text-purple-400 uppercase tracking-wide">
        Configuração do Teste A/B
      </span>
    </div>

    <div className="grid grid-cols-2 gap-3">
      <div className="space-y-1">
        <Label className="text-xs text-muted-foreground">Tamanho da amostra (%)</Label>
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={10}
            max={50}
            step={5}
            value={abTestSamplePct}
            onChange={e => setAbTestSamplePct(Number(e.target.value))}
            className="flex-1 h-1.5 accent-purple-500"
          />
          <span className="text-sm font-semibold text-foreground w-10 text-right">
            {abTestSamplePct}%
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          {abTestSamplePct}% do público recebe variantes; o restante recebe o vencedor.
        </p>
      </div>

      <div className="space-y-1">
        <Label className="text-xs text-muted-foreground">Avaliar vencedor após (horas)</Label>
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={1}
            max={72}
            step={1}
            value={abTestEvalHours}
            onChange={e => setAbTestEvalHours(Number(e.target.value))}
            className="flex-1 h-1.5 accent-purple-500"
          />
          <span className="text-sm font-semibold text-foreground w-10 text-right">
            {abTestEvalHours}h
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          Após {abTestEvalHours}h, a variante com maior taxa de abertura vence.
        </p>
      </div>
    </div>
  </div>
)}
```

- [ ] **Step 3: Adicionar estados para os novos campos**

```typescript
const [abTestSamplePct, setAbTestSamplePct] = useState(20)
const [abTestEvalHours, setAbTestEvalHours] = useState(24)
```

- [ ] **Step 4: Incluir os campos no payload de criação da campanha**

Onde a campanha é salva (insert no Supabase), adicionar:

```typescript
ab_test_sample_pct: bodyVariants.length >= 2 ? abTestSamplePct : 20,
ab_test_eval_hours: bodyVariants.length >= 2 ? abTestEvalHours : 24,
```

- [ ] **Step 5: Commit**

```bash
git add src/components/features/campaigns/CampaignCreateModal.tsx
git commit -m "feat(ab-test): configuração de amostra e horas de avaliação no modal de campanha"
```

---

## Task 4: Visualização de resultados no CampaignDetail

**Files:** `src/pages/CampaignDetail.tsx`

- [ ] **Step 1: Ler a seção de A/B test atual no CampaignDetail**

```bash
grep -n "variant\|A/B\|ab_winner\|body_variants" src/pages/CampaignDetail.tsx | head -20
```

- [ ] **Step 2: Adicionar seção de resultados A/B**

Localizar onde as métricas da campanha são exibidas e adicionar seção de A/B:

```tsx
{/* Resultados do A/B Test */}
{campaign.body_variants && campaign.body_variants.length >= 2 && (
  <div className="p-4 rounded-xl border bg-card space-y-3">
    <div className="flex items-center justify-between">
      <span className="text-sm font-bold text-foreground">Teste A/B</span>
      {campaign.ab_winner_selected_at ? (
        <span className="text-xs bg-green-500/15 text-green-600 dark:text-green-400 font-bold px-2 py-0.5 rounded-full">
          Vencedor selecionado
        </span>
      ) : (
        <span className="text-xs bg-purple-500/15 text-purple-600 dark:text-purple-400 font-medium px-2 py-0.5 rounded-full">
          Aguardando {campaign.ab_test_eval_hours}h após amostra
        </span>
      )}
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      {(campaign.body_variants as { body: string }[]).map((variant, i) => {
        const isWinner = campaign.ab_winner_variant === i
        return (
          <div
            key={i}
            className={`relative p-3 rounded-lg border text-sm ${
              isWinner
                ? 'border-green-500/40 bg-green-500/5'
                : 'border-border bg-muted/30'
            }`}
          >
            {isWinner && (
              <span className="absolute -top-2 right-2 text-[10px] bg-green-500 text-white font-bold px-1.5 py-0.5 rounded-full">
                🏆 Vencedor
              </span>
            )}
            <p className="font-semibold text-foreground mb-1">
              Variante {String.fromCharCode(65 + i)}
            </p>
            <p className="text-xs text-muted-foreground line-clamp-2">
              {typeof variant === 'string' ? variant : variant.body ?? '—'}
            </p>
          </div>
        )
      })}
    </div>

    {campaign.ab_winner_selected_at && (
      <p className="text-xs text-muted-foreground">
        Vencedor selecionado em{' '}
        {new Date(campaign.ab_winner_selected_at).toLocaleString('pt-BR')}
      </p>
    )}
  </div>
)}
```

- [ ] **Step 3: Garantir que `ab_winner_selected_at`, `ab_test_eval_hours`, `ab_test_sample_pct` estão nos tipos**

```bash
grep -n "ab_winner\|ab_test" src/types/database.ts
```

Se não existir, adicionar ao tipo `DbCampaign`:

```typescript
ab_test_sample_pct: number
ab_test_eval_hours: number
ab_winner_selected_at: string | null
```

- [ ] **Step 4: Build e verificar**

```bash
pnpm build 2>&1 | grep "error TS" | head -10
```

- [ ] **Step 5: Commit**

```bash
git add src/pages/CampaignDetail.tsx src/types/database.ts
git commit -m "feat(ab-test): exibir resultados e badge de vencedor no CampaignDetail"
```
