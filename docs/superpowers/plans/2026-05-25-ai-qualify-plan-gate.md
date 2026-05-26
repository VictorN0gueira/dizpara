# AI Qualify Plan Gate — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restringir `ai_qualify_lead` aos planos Pro e Business com defense-in-depth: 4 camadas independentes (migration SQL, DB trigger Postgres, runtime check no backend, locked state na UI).

**Architecture:** Migration 066 desabilita gatilhos Starter existentes, cria Postgres trigger para reagir a mudanças de plano e adiciona RLS RESTRICTIVE policies. O `trigger-processor` lê `organizations.plan` do banco antes de chamar a OpenAI. A UI mostra estado bloqueado com badge PRO e CTA de upgrade.

**Tech Stack:** PostgreSQL 15 (RLS RESTRICTIVE, AFTER UPDATE trigger), Supabase Edge Functions (Deno/TypeScript), React 18 + phosphor-icons, TanStack React Query.

---

## Mapa de Arquivos

| Arquivo | Ação | Responsabilidade |
|---|---|---|
| `supabase/migrations/066_ai_qualify_plan_gate.sql` | Criar | Toda a lógica de banco: disable existentes, DB trigger, RLS policies, fix seed |
| `supabase/functions/trigger-processor/index.ts` | Modificar | Runtime check de plano antes da chamada OpenAI |
| `src/pages/Automations.tsx` | Modificar | Locked state na lista e no modal de criação |

---

## Task 1: Migration 066 — Camadas de banco de dados

**Files:**
- Create: `supabase/migrations/066_ai_qualify_plan_gate.sql`

- [ ] **Step 1: Escrever a migration completa**

Crie o arquivo `supabase/migrations/066_ai_qualify_plan_gate.sql` com o seguinte conteúdo:

```sql
-- Migration 066: Gate de plano para qualificação por IA
--
-- 1. Desabilita ai_qualify_lead para orgs no plano 'inicial' (existentes)
-- 2. Cria função + trigger Postgres para reagir a mudanças de plano (downgrade/upgrade)
-- 3. Adiciona RLS RESTRICTIVE policies no INSERT e UPDATE da tabela triggers
-- 4. Corrige seed_default_triggers: só cria ai_qualify_lead em Pro/Business

-- ── 1. Desabilita gatilhos existentes de orgs Starter ────────────────────────
UPDATE public.triggers
SET enabled = false
WHERE action_type = 'ai_qualify_lead'
  AND org_id IN (
    SELECT id FROM public.organizations WHERE plan = 'inicial'
  );

-- ── 2. Função que reage a mudança de plano ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.sync_ai_triggers_on_plan_change()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  -- Downgrade para Starter: desabilita ai_qualify_lead imediatamente
  IF NEW.plan = 'inicial' AND OLD.plan IS DISTINCT FROM 'inicial' THEN
    UPDATE public.triggers
    SET enabled = false
    WHERE org_id = NEW.id
      AND action_type = 'ai_qualify_lead';

  -- Upgrade para Pro/Business: reabilita gatilhos desabilitados pelo downgrade
  ELSIF NEW.plan IN ('pro', 'business') AND OLD.plan = 'inicial' THEN
    UPDATE public.triggers
    SET enabled = true
    WHERE org_id = NEW.id
      AND action_type = 'ai_qualify_lead';

    -- Notifica in-app sobre a feature disponível
    INSERT INTO public.notifications (org_id, title, body, type, link)
    VALUES (
      NEW.id,
      '🤖 Qualificação por IA agora disponível!',
      'Seu plano foi atualizado. Acesse Automações para ativar a qualificação automática de leads via WhatsApp.',
      'success',
      '/automations'
    );
  END IF;

  RETURN NEW;
END;
$$;

-- Trigger: dispara APÓS UPDATE do campo plan (só quando plan realmente muda)
DROP TRIGGER IF EXISTS trg_sync_ai_triggers_on_plan_change ON public.organizations;
CREATE TRIGGER trg_sync_ai_triggers_on_plan_change
  AFTER UPDATE OF plan ON public.organizations
  FOR EACH ROW
  WHEN (OLD.plan IS DISTINCT FROM NEW.plan)
  EXECUTE FUNCTION public.sync_ai_triggers_on_plan_change();

-- ── 3. RLS RESTRICTIVE policies ──────────────────────────────────────────────
-- Bloqueia INSERT de ai_qualify_lead com enabled=true em orgs Starter.
-- Com AS RESTRICTIVE: esta policy usa AND com as políticas permissivas existentes.
-- Starter pode criar ai_qualify_lead com enabled=false (nunca executará de qualquer forma).
DROP POLICY IF EXISTS "triggers_ai_qualify_insert_gate" ON public.triggers;
CREATE POLICY "triggers_ai_qualify_insert_gate"
  ON public.triggers
  AS RESTRICTIVE
  FOR INSERT
  WITH CHECK (
    action_type != 'ai_qualify_lead'
    OR enabled = false
    OR (SELECT plan FROM public.organizations WHERE id = org_id) IN ('pro', 'business')
  );

-- Bloqueia UPDATE que tente setar enabled=true em ai_qualify_lead para Starter.
DROP POLICY IF EXISTS "triggers_ai_qualify_update_gate" ON public.triggers;
CREATE POLICY "triggers_ai_qualify_update_gate"
  ON public.triggers
  AS RESTRICTIVE
  FOR UPDATE
  WITH CHECK (
    action_type != 'ai_qualify_lead'
    OR enabled = false
    OR (SELECT plan FROM public.organizations WHERE id = org_id) IN ('pro', 'business')
  );

-- ── 4. Corrige seed_default_triggers ─────────────────────────────────────────
-- Só insere o gatilho de IA se o plano da org permitir.
CREATE OR REPLACE FUNCTION public.seed_default_triggers(p_org_id UUID)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE
  v_plan TEXT;
BEGIN
  -- Só insere se a org ainda não tem NENHUM gatilho (evita duplicar)
  IF EXISTS (SELECT 1 FROM public.triggers WHERE org_id = p_org_id LIMIT 1) THEN
    RETURN;
  END IF;

  -- 1. Novo lead → score base + tag "novo"
  INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
  VALUES (
    p_org_id,
    '🆕 Novo lead — registrar entrada',
    'lead_created',
    '{}',
    'update_score',
    '{"operation":"set","value":"30"}',
    '[
      {"action_type":"update_score","action_payload":{"operation":"set","value":"30"}},
      {"action_type":"add_tag","action_payload":{"tag":"novo"}},
      {"action_type":"add_note","action_payload":{"note":"Lead adicionado ao pipeline."}}
    ]'::jsonb,
    true
  );

  -- 2. Status → Em Contato → tag + nota + score +20
  INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
  VALUES (
    p_org_id,
    '📞 Em Contato — iniciar abordagem',
    'lead_status_changed',
    '{"to_status":"em_contato"}',
    'add_tag',
    '{"tag":"em-abordagem"}',
    '[
      {"action_type":"add_tag","action_payload":{"tag":"em-abordagem"}},
      {"action_type":"remove_tag","action_payload":{"tag":"novo"}},
      {"action_type":"update_score","action_payload":{"operation":"increment","value":"20"}},
      {"action_type":"add_note","action_payload":{"note":"Abordagem iniciada."}}
    ]'::jsonb,
    true
  );

  -- 3. Status → Qualificado → tag + nota + score 100
  INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
  VALUES (
    p_org_id,
    '✅ Qualificado — fechar negócio',
    'lead_status_changed',
    '{"to_status":"qualificado"}',
    'add_tag',
    '{"tag":"cliente"}',
    '[
      {"action_type":"add_tag","action_payload":{"tag":"cliente"}},
      {"action_type":"remove_tag","action_payload":{"tag":"em-abordagem"}},
      {"action_type":"update_score","action_payload":{"operation":"set","value":"100"}},
      {"action_type":"add_note","action_payload":{"note":"Lead qualificado como cliente."}}
    ]'::jsonb,
    true
  );

  -- 4. Status → Descartado → tag + nota + score 0
  INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
  VALUES (
    p_org_id,
    '🗑️ Descartado — encerrar lead',
    'lead_status_changed',
    '{"to_status":"descartado"}',
    'add_tag',
    '{"tag":"descartado"}',
    '[
      {"action_type":"add_tag","action_payload":{"tag":"descartado"}},
      {"action_type":"remove_tag","action_payload":{"tag":"em-abordagem"}},
      {"action_type":"remove_tag","action_payload":{"tag":"novo"}},
      {"action_type":"update_score","action_payload":{"operation":"set","value":"0"}},
      {"action_type":"add_note","action_payload":{"note":"Lead descartado."}}
    ]'::jsonb,
    true
  );

  -- 5. Mensagem recebida → qualificação por IA (APENAS Pro/Business)
  SELECT plan INTO v_plan FROM public.organizations WHERE id = p_org_id;
  IF v_plan IN ('pro', 'business') THEN
    INSERT INTO public.triggers (org_id, name, event_type, conditions, action_type, action_payload, actions, enabled)
    VALUES (
      p_org_id,
      '🤖 Qualificação automática por IA (WhatsApp)',
      'message_received',
      '{}',
      'ai_qualify_lead',
      '{}',
      '[{"action_type":"ai_qualify_lead","action_payload":{}}]'::jsonb,
      true
    );
  END IF;
END;
$$;
```

- [ ] **Step 2: Verificar sintaxe básica antes de aplicar**

```bash
cd "c:/Users/santo/Documents/Github/diz-para"
cat supabase/migrations/066_ai_qualify_plan_gate.sql | head -5
```
Esperado: primeiras linhas do arquivo aparecem sem erro.

- [ ] **Step 3: Commit da migration**

```bash
git add supabase/migrations/066_ai_qualify_plan_gate.sql
git commit -m "Feat: migration 066 — gate de plano para ai_qualify_lead (RLS + DB trigger + seed fix)"
```

---

## Task 2: Runtime check no trigger-processor — Camada 3

**Files:**
- Modify: `supabase/functions/trigger-processor/index.ts` (função `actionAiQualifyLead`, início)

- [ ] **Step 1: Adicionar plan check no início de `actionAiQualifyLead`**

Localize o início de `actionAiQualifyLead` (logo após a declaração da função):

```typescript
// ANTES:
  // Filtro de status: só processa leads em estado intermediário
  if (lead.status === 'qualificado' || lead.status === 'descartado') return

  // Sem API key configurada: log silencioso, não quebra o fluxo
  if (!OPENAI_API_KEY) {
```

Substitua por:

```typescript
  // Camada 3 — Defense in depth: verifica plano diretamente no banco
  // Nunca confia em cache, JWT ou payload — lê organizations.plan em tempo real
  const { data: orgPlan } = await supabase
    .from('organizations')
    .select('plan')
    .eq('id', lead.org_id)
    .single()

  if (!orgPlan || !['pro', 'business'].includes(orgPlan.plan)) {
    console.log(`[ai_qualify_lead] plano '${orgPlan?.plan ?? 'desconhecido'}' não autorizado — org ${lead.org_id}, lead ${lead.id}`)
    return
  }

  // Filtro de status: só processa leads em estado intermediário
  if (lead.status === 'qualificado' || lead.status === 'descartado') return

  // Sem API key configurada: log silencioso, não quebra o fluxo
  if (!OPENAI_API_KEY) {
```

- [ ] **Step 2: Verificar TypeScript sem erros**

```bash
cd "c:/Users/santo/Documents/Github/diz-para"
npx tsc --noEmit 2>&1 | head -20
```
Esperado: saída vazia (zero erros).

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/trigger-processor/index.ts
git commit -m "Feat: trigger-processor — plan check antes de chamar OpenAI (defense-in-depth camada 3)"
```

---

## Task 3: UI — Locked state em Automations.tsx (Camada 4)

**Files:**
- Modify: `src/pages/Automations.tsx`

Esta task tem 4 sub-mudanças: (a) import do ícone Lock, (b) tipo + campo `plan` no ACTION_CONFIG, (c) step 1 do modal com locked state, (d) lista de gatilhos com locked state.

- [ ] **Step 1: Adicionar `Lock` ao import de phosphor-icons**

Localize (linha ~4):
```typescript
import {
  Robot,
  Plus,
  Lightning,
```

Adicione `Lock,` após `Sparkle,`:
```typescript
import {
  Robot,
  Plus,
  Lightning,
  Play,
  Pause,
  Trash,
  WhatsappLogo,
  EnvelopeSimple,
  Tag,
  ArrowsClockwise,
  UserCirclePlus,
  Clock,
  CheckCircle,
  X,
  CircleNotch,
  Info,
  PencilSimple,
  ClipboardText,
  TagChevron,
  Note,
  Globe,
  UsersThree,
  TrendUp,
  Minus,
  Sparkle,
  Lock,
} from '@phosphor-icons/react'
```

- [ ] **Step 2: Adicionar campo `plan` no tipo e valor de ACTION_CONFIG**

Localize a definição do `ACTION_CONFIG` (linha ~52):
```typescript
const ACTION_CONFIG: Record<TriggerActionType, { label: string; desc: string; icon: React.ElementType; color: string }> = {
```

Substitua por:
```typescript
const ACTION_CONFIG: Record<TriggerActionType, { label: string; desc: string; icon: React.ElementType; color: string; plan?: string }> = {
```

Localize a entrada `ai_qualify_lead` (linha ~62):
```typescript
  ai_qualify_lead: { label: 'Qualificar por IA', desc: 'Analisa a resposta do WhatsApp com IA e qualifica leads com interesse genuíno', icon: Sparkle, color: 'text-violet-500' },
```

Substitua por:
```typescript
  ai_qualify_lead: { label: 'Qualificar por IA', desc: 'Analisa a resposta do WhatsApp com IA e qualifica leads com interesse genuíno', icon: Sparkle, color: 'text-violet-500', plan: 'pro' },
```

- [ ] **Step 3: Derivar `isAiAllowed` no TriggerModal (bloqueia criação)**

No `TriggerModal`, logo após `const { org } = useOrg()` (linha ~118):
```typescript
  const { org } = useOrg()
  const isEdit = !!initial
```

Adicione:
```typescript
  const { org } = useOrg()
  const isAiAllowed = org?.plan === 'pro' || org?.plan === 'business'
  const isEdit = !!initial
```

- [ ] **Step 4: Locked state no step 1 (seleção de ações)**

Localize o map de ações no step 1 (linha ~464):
```typescript
              {(Object.entries(ACTION_CONFIG) as [TriggerActionType, typeof ACTION_CONFIG[TriggerActionType]][]).map(([key, cfg]) => {
                  const Icon = cfg.icon
                  const isSelected = selectedActions.includes(key)
                  return (
                    <button key={key} type="button" onClick={() => toggleAction(key)}
                      className={`w-full flex items-center gap-3 p-3.5 rounded-2xl border-2 text-left transition-all ${isSelected ? 'border-brand-blue bg-brand-blue/5' : 'border-border hover:border-muted-foreground/30'}`}
                    >
                      <div className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 ${isSelected ? 'bg-brand-blue' : 'bg-muted'}`}>
                        <Icon size={18} className={isSelected ? 'text-white' : cfg.color} weight="fill" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold">{cfg.label}</p>
                        <p className="text-xs text-muted-foreground">{cfg.desc}</p>
                      </div>
                      <div className={`w-5 h-5 rounded-md border-2 flex-shrink-0 flex items-center justify-center transition-all ${isSelected ? 'bg-brand-blue border-brand-blue' : 'border-muted-foreground/30'}`}>
                        {isSelected && <CheckCircle size={13} className="text-white" weight="bold" />}
                      </div>
                    </button>
                  )
                })}
```

Substitua por:
```typescript
              {(Object.entries(ACTION_CONFIG) as [TriggerActionType, typeof ACTION_CONFIG[TriggerActionType]][]).map(([key, cfg]) => {
                  const Icon = cfg.icon
                  const isSelected = selectedActions.includes(key)
                  const isPlanLocked = !!cfg.plan && !isAiAllowed
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        if (isPlanLocked) {
                          toast.error('Qualificação por IA disponível apenas nos planos Pro e Business. Faça upgrade em Faturamento.')
                          return
                        }
                        toggleAction(key)
                      }}
                      className={[
                        'w-full flex items-center gap-3 p-3.5 rounded-2xl border-2 text-left transition-all',
                        isPlanLocked
                          ? 'border-border opacity-60 cursor-not-allowed'
                          : isSelected
                            ? 'border-brand-blue bg-brand-blue/5'
                            : 'border-border hover:border-muted-foreground/30',
                      ].join(' ')}
                    >
                      <div className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 ${isSelected && !isPlanLocked ? 'bg-brand-blue' : 'bg-muted'}`}>
                        {isPlanLocked
                          ? <Lock size={18} className="text-muted-foreground" weight="fill" />
                          : <Icon size={18} className={isSelected ? 'text-white' : cfg.color} weight="fill" />
                        }
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-semibold">{cfg.label}</p>
                          {isPlanLocked && (
                            <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-violet-100 dark:bg-violet-900/40 text-violet-600 dark:text-violet-400">
                              PRO
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {isPlanLocked ? 'Disponível nos planos Pro e Business' : cfg.desc}
                        </p>
                      </div>
                      {!isPlanLocked && (
                        <div className={`w-5 h-5 rounded-md border-2 flex-shrink-0 flex items-center justify-center transition-all ${isSelected ? 'bg-brand-blue border-brand-blue' : 'border-muted-foreground/30'}`}>
                          {isSelected && <CheckCircle size={13} className="text-white" weight="bold" />}
                        </div>
                      )}
                    </button>
                  )
                })}
```

- [ ] **Step 5: Bloquear `handleSave` se ai_qualify_lead selecionado sem plano**

No início de `handleSave` (linha ~219), após a validação de nome, adicione:

```typescript
  async function handleSave() {
    if (!name.trim()) { toast.error('Dê um nome ao gatilho'); return }
    if (selectedActions.length === 0) { toast.error('Selecione pelo menos uma ação'); return }

    // Bloqueia salvamento se ai_qualify_lead selecionado sem plano adequado
    if (selectedActions.includes('ai_qualify_lead') && !isAiAllowed) {
      toast.error('Qualificação por IA disponível apenas nos planos Pro e Business.')
      return
    }
```

- [ ] **Step 6: Locked state na lista de gatilhos (AutomationsPage)**

No `AutomationsPage`, logo após `const { org } = useOrg()` (linha ~779):
```typescript
  const { org } = useOrg()
  const qc = useQueryClient()
```

Adicione:
```typescript
  const { org } = useOrg()
  const isAiAllowed = org?.plan === 'pro' || org?.plan === 'business'
  const qc = useQueryClient()
```

Localize o botão de toggle na lista (linha ~955):
```typescript
                <button
                    onClick={() => toggleMutation.mutate({ id: trigger.id, enabled: !trigger.enabled })}
                    className={`p-2 rounded-xl transition-colors ${trigger.enabled ? 'text-green-600 hover:bg-green-100 dark:hover:bg-green-950/40' : 'text-muted-foreground hover:bg-muted'}`}
                    title={trigger.enabled ? 'Pausar' : 'Ativar'}
                  >
                    {trigger.enabled ? <Pause size={15} weight="fill" /> : <Play size={15} weight="fill" />}
                  </button>
```

Substitua por (adicione detecção de lock antes do botão):
```typescript
                {(() => {
                    const hasAiAction = displayActions.some(a => a.action_type === 'ai_qualify_lead')
                    const isAiLocked = hasAiAction && !isAiAllowed
                    return (
                      <button
                        onClick={() => {
                          if (isAiLocked) {
                            toast.error('Qualificação por IA disponível apenas nos planos Pro e Business.')
                            return
                          }
                          toggleMutation.mutate({ id: trigger.id, enabled: !trigger.enabled })
                        }}
                        className={`p-2 rounded-xl transition-colors ${
                          isAiLocked
                            ? 'text-muted-foreground/40 cursor-not-allowed'
                            : trigger.enabled
                              ? 'text-green-600 hover:bg-green-100 dark:hover:bg-green-950/40'
                              : 'text-muted-foreground hover:bg-muted'
                        }`}
                        title={isAiLocked ? 'Disponível no plano Pro' : trigger.enabled ? 'Pausar' : 'Ativar'}
                      >
                        {isAiLocked ? <Lock size={15} weight="fill" /> : trigger.enabled ? <Pause size={15} weight="fill" /> : <Play size={15} weight="fill" />}
                      </button>
                    )
                  })()}
```

- [ ] **Step 7: Verificar TypeScript sem erros**

```bash
cd "c:/Users/santo/Documents/Github/diz-para"
npx tsc --noEmit 2>&1 | head -30
```
Esperado: saída vazia (zero erros).

- [ ] **Step 8: Commit final**

```bash
git add src/pages/Automations.tsx
git commit -m "Feat: Automations UI — locked state para ai_qualify_lead em plano Starter (badge PRO + upgrade CTA)"
```

---

## Self-Review

**Spec coverage:**
- ✅ Disable existentes → Task 1 Step 1 (UPDATE triggers)
- ✅ DB trigger downgrade/upgrade → Task 1 Step 1 (sync_ai_triggers_on_plan_change)
- ✅ RLS RESTRICTIVE INSERT → Task 1 Step 1
- ✅ RLS RESTRICTIVE UPDATE → Task 1 Step 1
- ✅ seed_default_triggers fix → Task 1 Step 1
- ✅ Runtime plan check → Task 2 Step 1
- ✅ UI locked state ação → Task 3 Steps 3-5
- ✅ UI locked state lista → Task 3 Step 6
- ✅ Notificação no upgrade → Task 1 Step 1 (no DB trigger)

**Vetores de ataque:**
- ✅ Toggle no UI → disabled no botão + toast (Task 3 Step 6)
- ✅ INSERT via API com enabled=true → RLS RESTRICTIVE (Task 1)
- ✅ UPDATE via API para enabled=true → RLS RESTRICTIVE (Task 1)
- ✅ Execução mesmo com trigger enabled → Runtime check no DB (Task 2)
- ✅ Manipulação de JWT/plano em memória → Backend lê do banco (Task 2)
- ✅ Race condition downgrade→execução → DB trigger no mesmo commit (Task 1)
