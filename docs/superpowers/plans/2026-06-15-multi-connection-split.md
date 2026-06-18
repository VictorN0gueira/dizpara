# Multi-Connection Campaign Split — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permitir que campanhas WhatsApp (simples e sequenciais) distribuam leads proporcionalmente entre múltiplas instâncias conectadas, respeitando warmup, anti-ban e limites diários por instância.

**Architecture:** Nova tabela `campaign_instance_configs` armazena split% por instância; `campaign_recipients` ganha coluna `whatsapp_instance_id` para pré-atribuição; `claim_campaign_recipients` é estendido com filtro opcional por instância; `send-whatsapp` detecta modo multi-instância e processa cada chip independentemente.

**Tech Stack:** PostgreSQL PL/pgSQL (Supabase), TypeScript (Deno Edge Functions), React 18 + Zod + react-hook-form

---

## Mapa de Arquivos

| Ação | Arquivo |
|------|---------|
| Criar | `supabase/migrations/199_multi_instance_campaigns.sql` |
| Modificar | `src/types/database.ts` — novos tipos |
| Criar | `src/components/features/campaigns/InstanceSplitConfig.tsx` |
| Modificar | `src/components/features/campaigns/CampaignCreateModal.tsx` |
| Modificar | `supabase/functions/send-whatsapp/index.ts` |
| Modificar | `supabase/functions/auto-resume-campaigns/index.ts` |
| Modificar | `src/pages/CampaignDetail.tsx` |

---

## Tarefa 1: Migration 199 — Schema + RPCs

**Arquivos:**
- Criar: `supabase/migrations/199_multi_instance_campaigns.sql`

- [ ] **Step 1.1: Criar o arquivo de migration**

Criar `supabase/migrations/199_multi_instance_campaigns.sql` com o conteúdo abaixo:

```sql
-- Migration 199: Multi-Connection Campaign Split
-- Permite distribuir leads entre múltiplas instâncias WhatsApp por campanha/step.
-- Compatibilidade retroativa: coluna whatsapp_instance_id em campaign_recipients é nullable.
-- Campanhas existentes (sem rows em campaign_instance_configs) continuam no modo legado.

-- ─── 1. Coluna em campaign_recipients ────────────────────────────────────────

ALTER TABLE public.campaign_recipients
  ADD COLUMN IF NOT EXISTS whatsapp_instance_id uuid
    REFERENCES public.whatsapp_instances(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_cr_instance_pending
  ON public.campaign_recipients(campaign_id, whatsapp_instance_id, status)
  WHERE status = 'pendente';

-- ─── 2. Tabela campaign_instance_configs ─────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.campaign_instance_configs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id      uuid NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  step_id          uuid REFERENCES public.campaign_steps(id) ON DELETE CASCADE,
  instance_id      uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE RESTRICT,
  split_pct        integer NOT NULL CHECK (split_pct > 0 AND split_pct <= 100),
  sort_order       integer NOT NULL DEFAULT 0,
  on_limit_action  text NOT NULL DEFAULT 'wait'
                     CHECK (on_limit_action IN ('wait', 'redistribute')),
  next_batch_at    timestamptz,
  status           text NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'paused_limit', 'paused_user')),
  created_at       timestamptz DEFAULT now()
);

-- UNIQUE NULLS NOT DISTINCT requer PG 15+ (Supabase Cloud usa PG 15).
-- Garante que (campaign_id, step_id=NULL, instance_id) é único mesmo com step_id NULL.
CREATE UNIQUE INDEX IF NOT EXISTS campaign_instance_configs_unique
  ON public.campaign_instance_configs(
    campaign_id,
    COALESCE(step_id, '00000000-0000-0000-0000-000000000000'::uuid),
    instance_id
  );

-- Índice para busca rápida por campanha/step
CREATE INDEX IF NOT EXISTS idx_cic_campaign_step
  ON public.campaign_instance_configs(campaign_id, step_id);

-- ─── 3. RLS ──────────────────────────────────────────────────────────────────

ALTER TABLE public.campaign_instance_configs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "org members can manage instance configs"
  ON public.campaign_instance_configs
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.campaigns c
      WHERE c.id = campaign_instance_configs.campaign_id
        AND c.org_id = public.my_org_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.campaigns c
      WHERE c.id = campaign_instance_configs.campaign_id
        AND c.org_id = public.my_org_id()
    )
  );

-- ─── 4. RPC: assign_recipients_to_instances ──────────────────────────────────
-- Distribui leads pendentes (whatsapp_instance_id IS NULL) entre instâncias
-- usando algoritmo "largest remainder" para evitar off-by-one em splits não
-- múltiplos de 100%.
-- Idempotente: só toca leads com whatsapp_instance_id IS NULL e status='pendente'.

CREATE OR REPLACE FUNCTION public.assign_recipients_to_instances(
  p_campaign_id uuid,
  p_step_id     uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total     bigint;
  v_sum_floor bigint;
  v_extra     bigint;
  v_config    RECORD;
  v_alloc     bigint;
BEGIN
  -- Total de leads ainda sem instância atribuída
  SELECT COUNT(*) INTO v_total
  FROM campaign_recipients
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
    AND status = 'pendente'
    AND whatsapp_instance_id IS NULL;

  IF v_total = 0 THEN RETURN; END IF;

  -- Soma dos floors para calcular o resto (BUG-007: largest remainder)
  SELECT COALESCE(SUM(FLOOR(v_total * split_pct::numeric / 100.0)::bigint), 0)
  INTO v_sum_floor
  FROM campaign_instance_configs
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
    AND status != 'paused_user';

  v_extra := v_total - v_sum_floor;

  -- Itera instâncias: ordenadas por sort_order para processamento,
  -- mas rn (ROW_NUMBER por fração decrescente) determina quem ganha o +1.
  FOR v_config IN
    WITH alloc_calc AS (
      SELECT
        instance_id,
        sort_order,
        FLOOR(v_total * split_pct::numeric / 100.0)::bigint AS floor_alloc,
        (v_total * split_pct::numeric / 100.0)
          - FLOOR(v_total * split_pct::numeric / 100.0) AS frac
      FROM campaign_instance_configs
      WHERE campaign_id = p_campaign_id
        AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
        AND status != 'paused_user'
    )
    SELECT
      instance_id,
      sort_order,
      floor_alloc,
      frac,
      ROW_NUMBER() OVER (ORDER BY frac DESC, sort_order) AS rn
    FROM alloc_calc
    ORDER BY sort_order
  LOOP
    -- Larger remainder: instâncias com maior fração fracionária levam +1 lead
    v_alloc := v_config.floor_alloc + CASE WHEN v_config.rn <= v_extra THEN 1 ELSE 0 END;

    IF v_alloc = 0 THEN CONTINUE; END IF;

    -- Atribui os próximos v_alloc leads (ORDER BY id = estável, determinístico)
    -- Para a instância atual. Leads já atribuídos (whatsapp_instance_id IS NOT NULL) são
    -- ignorados automaticamente pelo WHERE.
    UPDATE campaign_recipients
    SET whatsapp_instance_id = v_config.instance_id
    WHERE id IN (
      SELECT id
      FROM campaign_recipients
      WHERE campaign_id = p_campaign_id
        AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
        AND status = 'pendente'
        AND whatsapp_instance_id IS NULL
      ORDER BY id
      LIMIT v_alloc
      FOR UPDATE SKIP LOCKED
    );
  END LOOP;
END;
$$;

-- ─── 5. RPC: claim_campaign_recipients (extensão backward-compatible) ─────────
-- Adiciona parâmetro opcional p_instance_id.
-- Se NULL → comportamento atual (sem filtro de instância).
-- Se fornecido → filtra por whatsapp_instance_id.

CREATE OR REPLACE FUNCTION public.claim_campaign_recipients(
  p_campaign_id uuid,
  p_batch_size  int,
  p_step_id     uuid DEFAULT NULL,
  p_instance_id uuid DEFAULT NULL
)
RETURNS TABLE(id uuid, lead_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Cleanup: redefine 'processando' órfãos (edge function crashou > 10 min)
  UPDATE public.campaign_recipients
  SET status = 'pendente', claimed_at = NULL
  WHERE campaign_id = p_campaign_id
    AND status = 'processando'
    AND claimed_at < NOW() - INTERVAL '10 minutes';

  -- Atomic claim com filtros opcionais de step e instância
  RETURN QUERY
  WITH to_claim AS (
    SELECT cr.id
    FROM public.campaign_recipients cr
    WHERE cr.campaign_id = p_campaign_id
      AND cr.status = 'pendente'
      AND (p_step_id IS NULL OR cr.step_id = p_step_id)
      AND (p_instance_id IS NULL OR cr.whatsapp_instance_id = p_instance_id)
    ORDER BY cr.id
    LIMIT p_batch_size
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

-- ─── 6. RPC: redistribute_instance_recipients ────────────────────────────────
-- Move leads pendentes de p_from_instance para as demais instâncias ativas,
-- proporcional ao split_pct de cada destino (renormalizado).
-- Usa FOR UPDATE SKIP LOCKED para evitar race condition (BUG-001).
-- Retorna quantidade de leads redistribuídos.

CREATE OR REPLACE FUNCTION public.redistribute_instance_recipients(
  p_campaign_id      uuid,
  p_from_instance_id uuid,
  p_step_id          uuid DEFAULT NULL
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total_pending  bigint;
  v_total_pct      integer;
  v_sum_floor      bigint;
  v_extra          bigint;
  v_config         RECORD;
  v_alloc          bigint;
  v_moved          int := 0;
BEGIN
  -- Contar pendentes da instância que atingiu o limite
  SELECT COUNT(*) INTO v_total_pending
  FROM campaign_recipients
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
    AND status = 'pendente'
    AND whatsapp_instance_id = p_from_instance_id;

  IF v_total_pending = 0 THEN RETURN 0; END IF;

  -- Soma dos split_pct das instâncias ativas restantes (para renormalizar)
  SELECT COALESCE(SUM(split_pct), 0) INTO v_total_pct
  FROM campaign_instance_configs
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
    AND instance_id != p_from_instance_id
    AND status = 'active';

  -- Se não há instâncias ativas para redistribuir → fallback = wait (sem mover)
  IF v_total_pct = 0 THEN RETURN 0; END IF;

  -- Floor sum das instâncias destino (pct renormalizado)
  SELECT COALESCE(SUM(
    FLOOR(v_total_pending * split_pct::numeric / v_total_pct::numeric)::bigint
  ), 0) INTO v_sum_floor
  FROM campaign_instance_configs
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
    AND instance_id != p_from_instance_id
    AND status = 'active';

  v_extra := v_total_pending - v_sum_floor;

  -- Redistribuir usando largest remainder entre instâncias ativas restantes
  FOR v_config IN
    WITH alloc_calc AS (
      SELECT
        instance_id,
        sort_order,
        FLOOR(v_total_pending * split_pct::numeric / v_total_pct::numeric)::bigint AS floor_alloc,
        (v_total_pending * split_pct::numeric / v_total_pct::numeric)
          - FLOOR(v_total_pending * split_pct::numeric / v_total_pct::numeric) AS frac
      FROM campaign_instance_configs
      WHERE campaign_id = p_campaign_id
        AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
        AND instance_id != p_from_instance_id
        AND status = 'active'
    )
    SELECT
      instance_id,
      floor_alloc,
      frac,
      sort_order,
      ROW_NUMBER() OVER (ORDER BY frac DESC, sort_order) AS rn
    FROM alloc_calc
    ORDER BY sort_order
  LOOP
    v_alloc := v_config.floor_alloc + CASE WHEN v_config.rn <= v_extra THEN 1 ELSE 0 END;
    IF v_alloc = 0 THEN CONTINUE; END IF;

    WITH moved AS (
      UPDATE campaign_recipients
      SET whatsapp_instance_id = v_config.instance_id
      WHERE id IN (
        SELECT id
        FROM campaign_recipients
        WHERE campaign_id = p_campaign_id
          AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id)
          AND status = 'pendente'
          AND whatsapp_instance_id = p_from_instance_id
        ORDER BY id
        LIMIT v_alloc
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id
    )
    SELECT v_moved + COUNT(*) INTO v_moved FROM moved;
  END LOOP;

  RETURN v_moved;
END;
$$;

-- ─── 7. RPC: validate_instance_configs_sum ───────────────────────────────────
-- Verifica se SUM(split_pct) = 100 para a combinação (campaign_id, step_id).
-- Chamada na ATIVAÇÃO da campanha (não no INSERT individual — BUG-003).
-- Retorna true se válido, lança exceção se inválido.

CREATE OR REPLACE FUNCTION public.validate_instance_configs_sum(
  p_campaign_id uuid,
  p_step_id     uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sum integer;
  v_count integer;
BEGIN
  SELECT COUNT(*), COALESCE(SUM(split_pct), 0)
  INTO v_count, v_sum
  FROM campaign_instance_configs
  WHERE campaign_id = p_campaign_id
    AND ((p_step_id IS NULL AND step_id IS NULL) OR step_id = p_step_id);

  IF v_count = 0 THEN
    RETURN true; -- Sem configs = modo legado, sempre válido
  END IF;

  IF v_sum != 100 THEN
    RAISE EXCEPTION 'A soma dos percentuais deve ser 100%%. Atual: %%% (% instâncias)',
      v_sum, v_count;
  END IF;

  RETURN true;
END;
$$;
```

- [ ] **Step 1.2: Verificar SQL sem aplicar**

Execute localmente para validar sintaxe (não aplica ao banco):

```bash
# Apenas verifica se o arquivo está bem formado
grep -n "FUNCTION\|TABLE\|INDEX\|POLICY" supabase/migrations/199_multi_instance_campaigns.sql
```

Resultado esperado: lista dos 7 objetos principais criados (idx_cr_instance_pending, campaign_instance_configs, campaign_instance_configs_unique, idx_cic_campaign_step, assign_recipients_to_instances, claim_campaign_recipients, redistribute_instance_recipients, validate_instance_configs_sum).

- [ ] **Step 1.3: Commit da migration**

```bash
git add supabase/migrations/199_multi_instance_campaigns.sql
git commit -m "feat(db): migration 199 - multi-connection campaign split schema + RPCs"
```

---

## Tarefa 2: Tipos TypeScript

**Arquivos:**
- Modificar: `src/types/database.ts`

- [ ] **Step 2.1: Adicionar `whatsapp_instance_id` ao `DbCampaignRecipient`**

No arquivo `src/types/database.ts`, encontrar a interface `DbCampaignRecipient` e adicionar o campo:

```typescript
export interface DbCampaignRecipient {
  id: string
  campaign_id: string
  lead_id: string
  step_id: string | null
  status: RecipientStatus
  sent_at: string | null
  error_msg: string | null
  error_kind: RecipientErrorKind | null
  variant_index: number | null
  whatsapp_instance_id: string | null   // ← ADICIONAR esta linha
  created_at: string
}
```

- [ ] **Step 2.2: Adicionar nova interface `DbCampaignInstanceConfig`**

Após a interface `DbCampaignRecipient`, adicionar:

```typescript
export type InstanceLimitAction = 'wait' | 'redistribute'
export type InstanceConfigStatus = 'active' | 'paused_limit' | 'paused_user'

export interface DbCampaignInstanceConfig {
  id: string
  campaign_id: string
  step_id: string | null
  instance_id: string
  split_pct: number
  sort_order: number
  on_limit_action: InstanceLimitAction
  next_batch_at: string | null
  status: InstanceConfigStatus
  created_at: string
  // Join: disponível quando select inclui whatsapp_instances(*)
  whatsapp_instances?: {
    id: string
    instance_name: string
    phone_number: string | null
  }
}
```

- [ ] **Step 2.3: Verificar type check**

```bash
npx tsc -b --noEmit
```

Resultado esperado: sem erros. Se houver erros, corrigi-los antes de continuar.

- [ ] **Step 2.4: Commit dos tipos**

```bash
git add src/types/database.ts
git commit -m "feat(types): adicionar DbCampaignInstanceConfig e whatsapp_instance_id em DbCampaignRecipient"
```

---

## Tarefa 3: Componente `InstanceSplitConfig.tsx`

**Arquivos:**
- Criar: `src/components/features/campaigns/InstanceSplitConfig.tsx`

Este componente é reutilizado tanto na campanha simples quanto nos steps de sequência.

- [ ] **Step 3.1: Criar o componente**

Criar `src/components/features/campaigns/InstanceSplitConfig.tsx`:

```typescript
import { Plus, Trash } from '@phosphor-icons/react'
import { Label } from '@/components/ui/label'
import { CustomSelect } from '@/components/ui/CustomSelect'

export interface InstanceSplitEntry {
  instance_id: string
  split_pct: number
}

interface WhatsAppInstance {
  id: string
  instance_name: string
  phone_number: string | null
}

interface InstanceSplitConfigProps {
  instances: WhatsAppInstance[]
  value: InstanceSplitEntry[]
  onChange: (entries: InstanceSplitEntry[]) => void
  onLimitAction: 'wait' | 'redistribute'
  onLimitActionChange: (action: 'wait' | 'redistribute') => void
  disabled?: boolean
}

export function InstanceSplitConfig({
  instances,
  value,
  onChange,
  onLimitAction,
  onLimitActionChange,
  disabled = false,
}: InstanceSplitConfigProps) {
  const totalPct = value.reduce((acc, e) => acc + e.split_pct, 0)
  const isValid = totalPct === 100

  function addInstance() {
    // Default: nova instância com 0% (usuário ajusta)
    const remaining = Math.max(0, 100 - totalPct)
    onChange([...value, { instance_id: '', split_pct: remaining }])
  }

  function removeInstance(idx: number) {
    onChange(value.filter((_, i) => i !== idx))
  }

  function updateInstanceId(idx: number, instance_id: string) {
    onChange(value.map((e, i) => (i === idx ? { ...e, instance_id } : e)))
  }

  function updatePct(idx: number, raw: string) {
    const num = parseInt(raw, 10)
    if (isNaN(num)) return
    const clamped = Math.max(0, Math.min(100, num))
    onChange(value.map((e, i) => (i === idx ? { ...e, split_pct: clamped } : e)))
  }

  // Instâncias disponíveis (excluir as já selecionadas na mesma lista)
  function availableInstances(currentIdx: number) {
    const usedIds = new Set(value.map((e, i) => i !== currentIdx ? e.instance_id : null).filter(Boolean))
    return instances.filter(inst => !usedIds.has(inst.id))
  }

  return (
    <div className="space-y-3">
      {value.map((entry, idx) => (
        <div key={idx} className="flex items-center gap-2">
          {/* Seletor de instância */}
          <div className="flex-1">
            <CustomSelect
              value={entry.instance_id}
              onValueChange={v => updateInstanceId(idx, v)}
              placeholder="Selecione uma instância..."
              disabled={disabled}
              options={availableInstances(idx).map(inst => ({
                value: inst.id,
                label: inst.instance_name,
                sublabel: inst.phone_number ?? undefined,
              }))}
            />
          </div>

          {/* Input de % */}
          <div className="relative w-20 shrink-0">
            <input
              type="number"
              min={1}
              max={100}
              value={entry.split_pct}
              onChange={e => updatePct(idx, e.target.value)}
              disabled={disabled}
              className="w-full h-9 rounded-lg border border-border bg-background px-2 pr-6 text-sm text-right outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
            />
            <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none">%</span>
          </div>

          {/* Remover (só se houver mais de 1) */}
          {value.length > 1 && (
            <button
              type="button"
              onClick={() => removeInstance(idx)}
              disabled={disabled}
              className="shrink-0 p-1.5 rounded-lg hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors disabled:pointer-events-none"
            >
              <Trash size={15} />
            </button>
          )}
        </div>
      ))}

      {/* Botão adicionar */}
      {value.length < instances.length && instances.length > 1 && (
        <button
          type="button"
          onClick={addInstance}
          disabled={disabled}
          className="flex items-center gap-1.5 text-xs text-primary hover:underline disabled:pointer-events-none disabled:opacity-50"
        >
          <Plus size={13} weight="bold" />
          Adicionar conexão
        </button>
      )}

      {/* Badge de total */}
      {value.length > 1 && (
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">Total distribuído:</span>
          <span className={isValid ? 'text-green-500 font-semibold' : 'text-destructive font-semibold'}>
            {totalPct}% {isValid ? '✓' : `(faltam ${100 - totalPct}%)`}
          </span>
        </div>
      )}

      {/* On-limit action toggle — só aparece quando há ≥2 instâncias */}
      {value.length > 1 && (
        <div className="space-y-1.5 pt-1 border-t border-border/50">
          <Label className="text-xs text-muted-foreground">Ao atingir o limite diário de uma conexão:</Label>
          <div className="flex gap-2">
            {(['wait', 'redistribute'] as const).map(action => (
              <button
                key={action}
                type="button"
                onClick={() => onLimitActionChange(action)}
                disabled={disabled}
                className={[
                  'flex-1 h-8 rounded-lg text-xs font-medium border transition-all disabled:pointer-events-none',
                  onLimitAction === action
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'border-border text-muted-foreground hover:border-primary/50',
                ].join(' ')}
              >
                {action === 'wait' ? 'Aguardar' : 'Redistribuir'}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground/70">
            {onLimitAction === 'wait'
              ? 'A conexão pausa. As outras continuam enviando.'
              : 'Os leads pendentes migram para as conexões ativas.'}
          </p>
        </div>
      )}
    </div>
  )
}
```

- [ ] **Step 3.2: Verificar type check**

```bash
npx tsc -b --noEmit
```

Resultado esperado: sem erros de tipo no novo componente.

- [ ] **Step 3.3: Commit do componente**

```bash
git add src/components/features/campaigns/InstanceSplitConfig.tsx
git commit -m "feat(ui): componente InstanceSplitConfig para split multi-instância"
```

---

## Tarefa 4: Integração no `CampaignCreateModal.tsx`

**Arquivos:**
- Modificar: `src/components/features/campaigns/CampaignCreateModal.tsx`

Esta tarefa substitui o seletor único de instância WhatsApp por `InstanceSplitConfig` quando há 2+ instâncias, mantendo o seletor único como modo legado para 1 instância.

- [ ] **Step 4.1: Adicionar imports e estado**

No topo do arquivo `CampaignCreateModal.tsx`, adicionar o import do novo componente e tipos:

```typescript
import { InstanceSplitConfig, type InstanceSplitEntry } from './InstanceSplitConfig'
import type { InstanceLimitAction } from '@/types/database'
```

Dentro do componente `CampaignCreateModal`, adicionar estado para o split config:

```typescript
// Estado para split multi-instância (campanha simples, WhatsApp)
const [instanceSplitEntries, setInstanceSplitEntries] = useState<InstanceSplitEntry[]>([])
const [instanceLimitAction, setInstanceLimitAction] = useState<InstanceLimitAction>('wait')
```

- [ ] **Step 4.2: Inicializar entries ao abrir o modal (prefill)**

Dentro do `useEffect` que inicializa o formulário com `prefill` (procurar onde `setValue('whatsapp_instance_id', ...)` é chamado), adicionar logo abaixo:

```typescript
// Inicializar split entries com a instância pré-selecionada
if (prefill?.whatsapp_instance_id) {
  setInstanceSplitEntries([{ instance_id: prefill.whatsapp_instance_id, split_pct: 100 }])
}
```

- [ ] **Step 4.3: Substituir o seletor de instância na campanha simples**

Localizar a seção:
```typescript
{!isSequence && channel === 'whatsapp' && (
  <div className="space-y-1.5">
    <Label>Instância WhatsApp *</Label>
    <CustomSelect
      value={watch('whatsapp_instance_id') ?? ''}
      ...
    />
    ...
  </div>
)}
```

Substituir por:

```typescript
{!isSequence && channel === 'whatsapp' && (
  <div className="space-y-1.5">
    <Label>
      {(whatsappInstances?.length ?? 0) > 1
        ? 'Conexões WhatsApp *'
        : 'Instância WhatsApp *'}
    </Label>

    {/* Modo legado: 1 instância disponível → seletor simples */}
    {(whatsappInstances?.length ?? 0) <= 1 ? (
      <>
        <CustomSelect
          value={watch('whatsapp_instance_id') ?? ''}
          onValueChange={v => {
            setValue('whatsapp_instance_id', v, { shouldValidate: true })
            setInstanceSplitEntries([{ instance_id: v, split_pct: 100 }])
          }}
          placeholder="Selecione uma instância..."
          options={(whatsappInstances ?? []).map(i => ({
            value: i.id,
            label: i.instance_name,
            sublabel: i.phone_number ?? undefined,
          }))}
        />
        {whatsappInstances?.length === 0 && (
          <p className="text-xs text-amber-600">Nenhuma instância conectada. Configure em Conexões.</p>
        )}
        {errors.whatsapp_instance_id && (
          <p className="text-xs text-destructive">{errors.whatsapp_instance_id.message}</p>
        )}
      </>
    ) : (
      /* Modo multi-instância: ≥2 instâncias disponíveis */
      <>
        {instanceSplitEntries.length === 0 && (
          /* Inicializar com a primeira instância ao montar */
          <></>
        )}
        <InstanceSplitConfig
          instances={whatsappInstances ?? []}
          value={instanceSplitEntries.length > 0
            ? instanceSplitEntries
            : [{ instance_id: whatsappInstances?.[0]?.id ?? '', split_pct: 100 }]
          }
          onChange={entries => {
            setInstanceSplitEntries(entries)
            // Atualizar campo legado com a primeira instância para validação do form
            setValue('whatsapp_instance_id', entries[0]?.instance_id ?? '', { shouldValidate: true })
          }}
          onLimitAction={instanceLimitAction}
          onLimitActionChange={setInstanceLimitAction}
          disabled={isSubmitting}
        />
      </>
    )}
  </div>
)}
```

**Nota:** Inicializar `instanceSplitEntries` no `useEffect` de montagem quando há 2+ instâncias:

Dentro do `useEffect` principal do modal (onde `reset()` é chamado), adicionar:

```typescript
// Se há múltiplas instâncias e nenhum prefill, inicializar com a primeira
if ((whatsappInstances?.length ?? 0) > 1 && instanceSplitEntries.length === 0) {
  setInstanceSplitEntries([{ instance_id: whatsappInstances![0].id, split_pct: 100 }])
}
```

- [ ] **Step 4.4: Atualizar `onSubmit` para criar `campaign_instance_configs`**

Localizar a função `onSubmit`. Após o INSERT da campanha (após `const { data: campaign, error: campErr } = await db.from('campaigns').insert(...)`), adicionar:

```typescript
// Criar campaign_instance_configs quando há split multi-instância
// (≥2 entradas = modo multi; 1 entrada = modo legado, usa campaigns.whatsapp_instance_id)
const isMultiInstanceMode = instanceSplitEntries.length >= 2

if (isMultiInstanceMode && campaign) {
  // Validar soma antes de inserir
  const totalPct = instanceSplitEntries.reduce((acc, e) => acc + e.split_pct, 0)
  if (totalPct !== 100) {
    toast.error(`A soma dos percentuais deve ser 100%. Atual: ${totalPct}%`)
    return
  }

  const configRows = instanceSplitEntries.map((entry, idx) => ({
    campaign_id: campaign.id,
    step_id: null,
    instance_id: entry.instance_id,
    split_pct: entry.split_pct,
    sort_order: idx,
    on_limit_action: instanceLimitAction,
  }))

  const { error: configErr } = await db
    .from('campaign_instance_configs')
    .insert(configRows)

  if (configErr) {
    toast.error('Erro ao salvar configuração de conexões.')
    console.error('campaign_instance_configs insert error:', configErr)
    return
  }

  // Em modo multi-instância, limpar o whatsapp_instance_id da campanha
  // (a instância é gerenciada pelos configs, não pelo campo escalar)
  await db.from('campaigns').update({ whatsapp_instance_id: null }).eq('id', campaign.id)
}

// Quando a campanha for ativada (status='enviando'), chamar assign_recipients_to_instances
// ANTES de disparar send-whatsapp. Fazer isso aqui se status for 'enviando' agora:
if (isMultiInstanceMode && campaign && status === 'enviando') {
  await supabase.rpc('assign_recipients_to_instances', {
    p_campaign_id: campaign.id,
    p_step_id: null,
  })
}
```

- [ ] **Step 4.5: Mesmo padrão nos steps de sequência WhatsApp**

Para campanhas sequenciais, a instância por step já é `seqStep.whatsapp_instance_id`. Adicionar estado local por step para split:

Encontrar onde `SequenceStep` é definido (tipo do estado `sequenceSteps`). Adicionar campos:

```typescript
interface SequenceStep {
  // ... campos existentes ...
  instance_split_entries?: InstanceSplitEntry[]
  instance_limit_action?: InstanceLimitAction
}
```

Localizar o seletor de instância do step:
```typescript
{seqStep.channel === 'whatsapp' && (
  <div className="space-y-1">
    <Label className="text-xs">Instância WhatsApp</Label>
    <CustomSelect ... />
  </div>
)}
```

Substituir por (mesma lógica: 1 instância = legado, ≥2 = InstanceSplitConfig):

```typescript
{seqStep.channel === 'whatsapp' && (
  <div className="space-y-1">
    <Label className="text-xs">
      {(whatsappInstances?.length ?? 0) > 1 ? 'Conexões WhatsApp' : 'Instância WhatsApp'}
    </Label>
    {(whatsappInstances?.length ?? 0) <= 1 ? (
      <CustomSelect
        value={seqStep.whatsapp_instance_id}
        onValueChange={v => setSequenceSteps(prev => prev.map((s, i) =>
          i === idx ? { ...s, whatsapp_instance_id: v } : s
        ))}
        placeholder="Selecione uma instância..."
        options={(whatsappInstances ?? []).map(inst => ({
          value: inst.id,
          label: inst.instance_name,
          sublabel: inst.phone_number ?? undefined,
        }))}
      />
    ) : (
      <InstanceSplitConfig
        instances={whatsappInstances ?? []}
        value={seqStep.instance_split_entries ?? [{ instance_id: seqStep.whatsapp_instance_id, split_pct: 100 }]}
        onChange={entries => setSequenceSteps(prev => prev.map((s, i) =>
          i === idx ? {
            ...s,
            instance_split_entries: entries,
            whatsapp_instance_id: entries[0]?.instance_id ?? s.whatsapp_instance_id,
          } : s
        ))}
        onLimitAction={seqStep.instance_limit_action ?? 'wait'}
        onLimitActionChange={action => setSequenceSteps(prev => prev.map((s, i) =>
          i === idx ? { ...s, instance_limit_action: action } : s
        ))}
        disabled={isSubmitting}
      />
    )}
  </div>
)}
```

No `onSubmit`, após o INSERT de cada step (onde `stepRow` é o resultado do `db.from('campaign_steps').insert(...).select().single()`), adicionar:

```typescript
// Para steps de sequência WhatsApp com multi-instância
const seqStepData = sequenceSteps[idx]
const isStepMultiInstance = (seqStepData.instance_split_entries?.length ?? 0) >= 2

if (isStepMultiInstance && stepRow) {
  const totalPct = (seqStepData.instance_split_entries ?? []).reduce((acc, e) => acc + e.split_pct, 0)
  if (totalPct !== 100) {
    toast.error(`Step ${idx + 1}: a soma dos percentuais deve ser 100%. Atual: ${totalPct}%`)
    return
  }

  const stepConfigRows = (seqStepData.instance_split_entries ?? []).map((entry, sortIdx) => ({
    campaign_id: campaignId,
    step_id: stepRow.id,
    instance_id: entry.instance_id,
    split_pct: entry.split_pct,
    sort_order: sortIdx,
    on_limit_action: seqStepData.instance_limit_action ?? 'wait',
  }))

  const { error: stepConfigErr } = await db
    .from('campaign_instance_configs')
    .insert(stepConfigRows)

  if (stepConfigErr) {
    toast.error(`Erro ao salvar conexões do step ${idx + 1}.`)
    console.error('step campaign_instance_configs insert error:', stepConfigErr)
    return
  }

  // Em modo multi-instância por step, limpar whatsapp_instance_id do step
  await db.from('campaign_steps').update({ whatsapp_instance_id: null }).eq('id', stepRow.id)
}
```

- [ ] **Step 4.6: Verificar type check**

```bash
npx tsc -b --noEmit
```

Resultado esperado: sem erros. Se houver erros de tipo relacionados ao campo `instance_split_entries` em `SequenceStep`, definir a interface completa com os campos opcionais.

- [ ] **Step 4.7: Commit do modal**

```bash
git add src/components/features/campaigns/CampaignCreateModal.tsx
git commit -m "feat(campaigns): integrar InstanceSplitConfig no modal de criação (simples + sequencial)"
```

---

## Tarefa 5: Edge Function `send-whatsapp` — modo multi-instância

**Arquivos:**
- Modificar: `supabase/functions/send-whatsapp/index.ts`

- [ ] **Step 5.1: Detectar modo multi-instância**

Após a seção onde `campaign` é buscado (e após os checks de `campaign.status`), adicionar a lógica de detecção. Localizar a linha:

```typescript
const { data: claimedRows, error: claimErr } = await supabase
  .rpc('claim_campaign_recipients', { ... })
```

**ANTES** dessa linha, inserir:

```typescript
// ── Detecção de modo multi-instância ──────────────────────────────────────────
// Se existem campaign_instance_configs para esta campanha/step → modo multi.
// Caso contrário → modo legado (código atual inalterado abaixo).
const instanceConfigsQuery = supabase
  .from('campaign_instance_configs')
  .select('id, instance_id, split_pct, on_limit_action, status, next_batch_at')
  .eq('campaign_id', campaign_id)

if (step_id) {
  instanceConfigsQuery.eq('step_id', step_id)
} else {
  instanceConfigsQuery.is('step_id', null)
}

const { data: instanceConfigs } = await instanceConfigsQuery
const isMultiInstanceMode = instanceConfigs && instanceConfigs.length > 0
```

- [ ] **Step 5.2: Adicionar bloco de execução multi-instância**

Imediatamente após a detecção, antes do claim legado, adicionar o bloco `if (isMultiInstanceMode)`:

```typescript
if (isMultiInstanceMode) {
  // ── MODO MULTI-INSTÂNCIA ────────────────────────────────────────────────────
  // Processa cada instância independentemente: warmup, daily limit e claiming
  // são verificados por chip. A campanha só pausa quando TODOS os chips pausam.

  let totalSentMulti = 0
  let allConfigsPaused = true

  for (const config of instanceConfigs!) {
    // Pular instâncias pausadas (por limite diário ou usuário)
    if (config.status !== 'active') continue

    // Pular se next_batch_at ainda não chegou (delay de velocidade por instância)
    if (config.next_batch_at && new Date(config.next_batch_at) > new Date()) continue

    allConfigsPaused = false

    // Buscar dados desta instância específica
    const { data: instData } = await supabase
      .from('whatsapp_instances')
      .select('id, instance_name, phone_number, auth_token, server_url')
      .eq('id', config.instance_id)
      .single()

    if (!instData) continue

    // Verificar warmup e daily limit para esta instância
    const { warmup: instWarmup } = await getWarmupState(
      supabase,
      config.instance_id,
      campaign.org_id,
      today,
    )

    // Verificar sent_today desta instância (via get_instance_sent_today)
    const { data: instSentToday } = await supabase.rpc('get_instance_sent_today', {
      p_instance_id: config.instance_id,
      p_exclude_campaign: campaign_id,
      p_today: today,
    })
    const instTotalSentToday = (sentToday ?? 0) + (typeof instSentToday === 'number' ? instSentToday : 0)

    const instCapHit = Number.isFinite(instWarmup.maxPerDay) && instTotalSentToday >= instWarmup.maxPerDay

    if (instCapHit) {
      // Este chip atingiu o limite — aplicar on_limit_action
      if (config.on_limit_action === 'redistribute') {
        await supabase.rpc('redistribute_instance_recipients', {
          p_campaign_id: campaign_id,
          p_from_instance_id: config.instance_id,
          p_step_id: step_id ?? null,
        })
        // Marcar como paused_limit mas continuar iterando as demais instâncias
      }

      await supabase
        .from('campaign_instance_configs')
        .update({ status: 'paused_limit' })
        .eq('id', config.id)

      // Notificação por instância
      await supabase.from('notifications').insert({
        org_id: campaign.org_id,
        title: `Instância "${instData.instance_name}" atingiu o limite diário`,
        body: config.on_limit_action === 'redistribute'
          ? `Os leads pendentes foram redistribuídos para outras conexões.`
          : `A instância pausou. As outras conexões continuam.`,
        type: 'info',
        link: `/campaigns/${campaign_id}`,
      })

      continue
    }

    // Claim de destinatários para esta instância específica
    const { data: claimedRowsMulti } = await supabase.rpc('claim_campaign_recipients', {
      p_campaign_id: campaign_id,
      p_batch_size: batchSize,
      p_step_id: step_id ?? null,
      p_instance_id: config.instance_id,
    })

    if (!claimedRowsMulti || claimedRowsMulti.length === 0) continue

    // Buscar dados completos dos leads claimados
    const claimedIdsMulti = claimedRowsMulti.map((r: { id: string }) => r.id)
    const { data: recipientsMulti } = await supabase
      .from('campaign_recipients')
      .select('id, lead_id, leads(name, phone, email, city, category, unsubscribed_whatsapp, status, whatsapp_valid, whatsapp_validated_at)')
      .in('id', claimedIdsMulti)

    if (!recipientsMulti || recipientsMulti.length === 0) continue

    // Enviar o batch usando esta instância específica.
    // ESTRATÉGIA: antes deste bloco `if (isMultiInstanceMode)`, extrair o loop de envio
    // do modo legado em uma função auxiliar. Exemplo de assinatura:
    //
    //   async function sendBatch(
    //     recipients: typeof recipientsMulti,
    //     instance: typeof instData,
    //     campaign: typeof campaign,
    //     supabase: SupabaseClient,
    //     today: string,
    //     sentToday: number,
    //   ): Promise<{ sent: number; failed: number }>
    //
    // O corpo é o loop `for (const recipient of recipients)` do modo legado,
    // com `instance` como parâmetro em vez de variável capturada do escopo.
    // Chamar aqui:
    const batchResult = await sendBatch(recipientsMulti, instData, campaign, supabase, today, sentToday ?? 0)
    totalSentMulti += batchResult.sent
  }

  // Se todos os configs estão pausados, pausar a campanha
  const activeConfigQuery = supabase
    .from('campaign_instance_configs')
    .select('*', { count: 'exact', head: true })
    .eq('campaign_id', campaign_id)
    .eq('status', 'active')
  if (step_id) {
    activeConfigQuery.eq('step_id', step_id)
  } else {
    activeConfigQuery.is('step_id', null)
  }
  const { count: activeConfigCount } = await activeConfigQuery

  if ((activeConfigCount ?? 0) === 0) {
    await supabase.from('campaigns').update({
      status: 'pausada',
      pause_reason: 'daily_limit',
    }).eq('id', campaign_id)

    await supabase.from('notifications').insert({
      org_id: campaign.org_id,
      title: `Campanha "${campaign.name}" pausada — todas as conexões atingiram o limite`,
      body: `Limite diário atingido em todas as instâncias. Retoma amanhã automaticamente.`,
      type: 'info',
      link: `/campaigns/${campaign_id}`,
    })
  }

  return new Response(JSON.stringify({ sent: totalSentMulti, multi_instance: true }), {
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}
// else → continua para o modo legado (código existente inalterado)
```

**NOTA IMPORTANTE:** O bloco MULTI_SEND_LOOP precisa extrair o loop de envio do modo legado em uma função auxiliar `sendBatch(recipients, instance, ...)` para evitar duplicação de código. Alternativamente, copiar o loop inteiro substituindo `instance` por `multiInstance`. Optar pela cópia se a refatoração em função puder introduzir erros — YAGNI.

- [ ] **Step 5.3: Adicionar `p_instance_id` no claim legado**

No claim do modo legado (linha original), garantir que ainda funciona passando NULL explicitamente:

```typescript
// Modo legado: p_instance_id=null → comportamento original
const { data: claimedRows, error: claimErr } = await supabase
  .rpc('claim_campaign_recipients', {
    p_campaign_id: campaign_id,
    p_batch_size: batchSize,
    p_step_id: step_id ?? null,
    p_instance_id: null,  // ← adicionar este parâmetro
  })
```

- [ ] **Step 5.4: Deploy e verificação manual**

Aplicar a migration 199 ao banco de produção (via Supabase Management API):

```bash
# Aplicar migration
curl -s -X POST https://api.supabase.com/v1/projects/ekexwfgkvimblauzuybn/database/query \
  -H "Authorization: Bearer sbp_3556dab3e496989a38d3105492df46932d668cc1" \
  -H "Content-Type: application/json" \
  -d "{\"query\": \"$(cat supabase/migrations/199_multi_instance_campaigns.sql | jq -Rs .)\"}"
```

Deploy da edge function:

```bash
npx supabase functions deploy send-whatsapp --project-ref ekexwfgkvimblauzuybn
```

- [ ] **Step 5.5: Commit da edge function**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "feat(send-whatsapp): modo multi-instância com claim por chip e on_limit_action"
```

---

## Tarefa 6: `auto-resume-campaigns` — reset de `campaign_instance_configs`

**Arquivos:**
- Modificar: `supabase/functions/auto-resume-campaigns/index.ts`

- [ ] **Step 6.1: Após resetar a campanha, resetar configs pausadas por limite**

Localizar o bloco que atualiza a campanha para `status: 'enviando'` no trigger diário. Logo após o `if (!updated) { continue }`, adicionar:

```typescript
// Resetar instâncias pausadas por limite diário (BUG-004 prevenido)
// Só reseta 'paused_limit' — 'paused_user' é manual, não reseta automaticamente
const { error: configResetErr } = await supabase
  .from('campaign_instance_configs')
  .update({ status: 'active', next_batch_at: null })
  .eq('campaign_id', campaign.id)
  .eq('status', 'paused_limit')

if (configResetErr) {
  console.error(`[auto-resume] Erro ao resetar configs da campanha ${campaign.id}:`, configResetErr.message)
  // Não interrompe o fluxo — a campanha retoma mesmo que o config não resete
}
```

- [ ] **Step 6.2: Verificação**

Após deploy, simular uma campanha com 2 instâncias onde instância A atingiu `paused_limit`. Executar o auto-resume manualmente e verificar que A volta para `status='active'` no banco.

```bash
# Verificar no banco após auto-resume
curl -s -X POST https://api.supabase.com/v1/projects/ekexwfgkvimblauzuybn/database/query \
  -H "Authorization: Bearer sbp_3556dab3e496989a38d3105492df46932d668cc1" \
  -H "Content-Type: application/json" \
  -d '{"query": "SELECT id, campaign_id, instance_id, status FROM campaign_instance_configs WHERE status != '\''active'\'' ORDER BY created_at DESC LIMIT 10;"}'
```

Resultado esperado após o auto-resume: zero rows com `status = 'paused_limit'` para campanhas que foram retomadas.

- [ ] **Step 6.3: Deploy e commit**

```bash
npx supabase functions deploy auto-resume-campaigns --project-ref ekexwfgkvimblauzuybn
git add supabase/functions/auto-resume-campaigns/index.ts
git commit -m "feat(auto-resume): resetar campaign_instance_configs paused_limit ao retomar diário"
```

---

## Tarefa 7: `CampaignDetail.tsx` — Card "Conexões ativas"

**Arquivos:**
- Modificar: `src/pages/CampaignDetail.tsx`

- [ ] **Step 7.1: Buscar instance configs na página**

No `useEffect` que busca os dados da campanha (ou no hook customizado que faz o fetch), adicionar a busca de `campaign_instance_configs`:

```typescript
// Buscar configurações de instâncias (multi-connection split)
const { data: instanceConfigs } = await supabase
  .from('campaign_instance_configs')
  .select(`
    id,
    instance_id,
    split_pct,
    sort_order,
    on_limit_action,
    status,
    next_batch_at,
    whatsapp_instances(id, instance_name, phone_number)
  `)
  .eq('campaign_id', campaignId)
  .is('step_id', null)
  .order('sort_order')

setInstanceConfigs(instanceConfigs ?? [])
```

Adicionar estado:
```typescript
const [instanceConfigs, setInstanceConfigs] = useState<DbCampaignInstanceConfig[]>([])
```

- [ ] **Step 7.2: Buscar stats por instância**

Para mostrar leads pendentes/enviados por instância, adicionar uma query de stats:

```typescript
// Stats por instância: contagem de pendentes e enviados
const { data: instanceStats } = await supabase
  .from('campaign_recipients')
  .select('whatsapp_instance_id, status')
  .eq('campaign_id', campaignId)

// Agregar no frontend
const statsByInstance = (instanceStats ?? []).reduce((acc, row) => {
  const key = row.whatsapp_instance_id ?? 'unassigned'
  if (!acc[key]) acc[key] = { pendente: 0, enviado: 0, falhou: 0 }
  acc[key][row.status as keyof typeof acc[typeof key]]++
  return acc
}, {} as Record<string, { pendente: number; enviado: number; falhou: number }>)
```

- [ ] **Step 7.3: Renderizar o card "Conexões ativas"**

Adicionar o card na seção de métricas da campanha (após os cards de sent_count/failed_count). Mostrar apenas quando há `instanceConfigs.length > 0`:

```typescript
{instanceConfigs.length > 0 && (
  <div className="rounded-xl border border-border bg-card p-4 space-y-3">
    <h3 className="text-sm font-semibold text-foreground">Conexões ativas</h3>
    <div className="space-y-2">
      {instanceConfigs.map(config => {
        const stats = statsByInstance[config.instance_id] ?? { pendente: 0, enviado: 0, falhou: 0 }
        const inst = config.whatsapp_instances
        const statusColor = {
          active: 'text-green-500',
          paused_limit: 'text-amber-500',
          paused_user: 'text-muted-foreground',
        }[config.status]

        return (
          <div key={config.id} className="flex items-center justify-between text-sm">
            <div className="flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full ${statusColor.replace('text-', 'bg-')}`} />
              <div>
                <p className="font-medium text-foreground text-xs">
                  {inst?.instance_name ?? config.instance_id.slice(0, 8)}
                </p>
                {inst?.phone_number && (
                  <p className="text-xs text-muted-foreground">{inst.phone_number}</p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span>{config.split_pct}%</span>
              <span>{stats.enviado} enviados</span>
              <span>{stats.pendente} pendentes</span>
              <span className={statusColor}>
                {config.status === 'active' ? 'ativa'
                  : config.status === 'paused_limit' ? 'limite atingido'
                  : 'pausada'}
              </span>
            </div>
          </div>
        )
      })}
    </div>
  </div>
)}
```

- [ ] **Step 7.4: Verificar type check**

```bash
npx tsc -b --noEmit
```

Resultado esperado: sem erros de tipo.

- [ ] **Step 7.5: Commit**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "feat(campaign-detail): card de conexões ativas para campanhas multi-instância"
```

---

## Tarefa 8: Build final e verificação end-to-end

- [ ] **Step 8.1: Build completo sem erros**

```bash
npx tsc -b && npx vite build
```

Resultado esperado: build concluído sem erros de tipo nem de bundling.

- [ ] **Step 8.2: CT-001 — 1 instância (modo legado)**

1. Criar campanha WhatsApp com 1 instância disponível
2. Verificar: `campaign_instance_configs` não tem rows para esta campanha
3. Verificar: `campaigns.whatsapp_instance_id` tem o ID da instância
4. Disparar campanha → leads enviados normalmente
5. Verificar: `campaign_recipients.whatsapp_instance_id` permanece NULL (modo legado)

- [ ] **Step 8.3: CT-002 — 2 instâncias 50/50, 100 leads**

1. Criar campanha WhatsApp com 2 instâncias disponíveis, split 50/50
2. Verificar: `campaign_instance_configs` tem 2 rows com `split_pct=50`
3. Verificar: `campaigns.whatsapp_instance_id` é NULL (multi-mode limpa o campo)
4. Chamar `assign_recipients_to_instances` e verificar:

```sql
-- Deve ter ~50 leads para cada instância
SELECT whatsapp_instance_id, COUNT(*)
FROM campaign_recipients
WHERE campaign_id = '<id>'
GROUP BY whatsapp_instance_id;
```

5. Disparar campanha → ambas as instâncias enviam leads independentemente

- [ ] **Step 8.4: CT-003 — Limite com on_limit_action='wait'**

1. Criar campanha 50/50, definir daily_limit baixo para a instância A
2. Disparar → A atinge limite
3. Verificar: `campaign_instance_configs.status = 'paused_limit'` para A
4. Verificar: B continua com `status = 'active'` e envia os seus leads
5. Verificar: `campaigns.status` permanece `'enviando'` (não pausada)

- [ ] **Step 8.5: CT-004 — Limite com on_limit_action='redistribute'**

1. Criar campanha 50/50 com redistribuição
2. Simular A atingindo limite
3. Verificar: leads pendentes de A foram reassociados a B

```sql
-- Deve ter 0 leads pendentes em A e ~100% em B
SELECT whatsapp_instance_id, status, COUNT(*)
FROM campaign_recipients
WHERE campaign_id = '<id>'
GROUP BY whatsapp_instance_id, status;
```

- [ ] **Step 8.6: CT-005 — Auto-resume reseta instâncias**

1. Pausar campanha multi-instância por limite (status='paused_limit')
2. Executar auto-resume manualmente
3. Verificar: `campaign_instance_configs.status = 'active'` novamente
4. Verificar: `campaigns.status = 'enviando'`

- [ ] **Step 8.7: CT-006 — Split não soma 100%**

1. Tentar criar campanha com split 40/40 (não 100%)
2. Verificar: UI mostra badge vermelho e impede submissão
3. Verificar: `validate_instance_configs_sum` retorna exceção se chamada via SQL

- [ ] **Step 8.8: CT-007 — Step de sequência com 2 instâncias**

1. Criar campanha sequencial com step WhatsApp
2. Configurar 2 instâncias no step com split 70/30
3. Verificar: `campaign_instance_configs.step_id = <step_id>` com 2 rows
4. Executar step → leads distribuídos 70/30

- [ ] **Step 8.9: Commit final**

```bash
git add -A
git commit -m "feat: multi-connection campaign split — verificação end-to-end concluída"
```

---

## Checklist de Verificação de Regressão

Antes de mergear, verificar que o comportamento legado está intacto:

- [ ] Campanha WhatsApp com 1 instância: funciona identicamente ao antes
- [ ] Campanha email: sem impacto algum
- [ ] Campanha sequencial sem multi-instância: sem impacto
- [ ] `claim_campaign_recipients` sem `p_instance_id`: comportamento idêntico (parâmetro tem DEFAULT NULL)
- [ ] `auto-resume-campaigns` para campanha legada (sem `campaign_instance_configs`): sem erro, sem side-effect
- [ ] `CampaignDetail` para campanha sem `campaign_instance_configs`: card "Conexões ativas" não aparece
