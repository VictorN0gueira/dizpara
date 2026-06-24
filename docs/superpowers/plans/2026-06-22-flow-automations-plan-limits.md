# Fluxos PLUS — Limites por Plano — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Impor limites por plano para Fluxos PLUS com enforcement inquebrável no DB, UX clara no frontend e menção em todos os pontos de venda (landing, billing, emails, upgrade/downgrade cards).

**Architecture:** PostgreSQL BEFORE INSERT trigger (enforcement inquebrável — bloqueia todos os caminhos de escrita incluindo service_role) + OrgContext (limite derivado do plano sem query extra) + FlowAutomationsList (UX de limite + toast amigável) + stripe-webhook (desativa flows excedentes no downgrade).

**Tech Stack:** PostgreSQL (plpgsql trigger), Supabase Edge Functions (Deno/TypeScript), React + TanStack Query, TypeScript.

---

## File Structure

| Arquivo | Ação |
|---------|------|
| `supabase/migrations/230_flow_automations_plan_limit.sql` | Criar |
| `src/contexts/OrgContext.tsx` | Modificar |
| `src/components/features/flow-editor/FlowAutomationsList.tsx` | Modificar |
| `supabase/functions/_shared/plan-limits.ts` | Criar |
| `supabase/functions/stripe-webhook/index.ts` | Modificar |
| `src/pages/Landing.tsx` | Modificar |
| `src/pages/Billing.tsx` | Modificar |
| `src/components/PlanChangeNotification.tsx` | Modificar |
| `supabase/functions/_shared/transactional-templates.ts` | Modificar |

---

### Task 1: Migration 230 — DB trigger de enforcement inquebrável

**Files:**
- Create: `supabase/migrations/230_flow_automations_plan_limit.sql`

- [ ] **Step 1: Criar o arquivo de migration**

```sql
-- ─────────────────────────────────────────────────────────────────────────────
-- 230: Limites de Fluxos PLUS por plano — enforcement inquebrável via trigger
-- Básico: 1  |  Starter: 5  |  Pro: 10  |  Business: 25
-- IMPORTANTE: manter em sync com src/contexts/OrgContext.tsx FLOW_AUTOMATIONS_LIMITS
--             e supabase/functions/_shared/plan-limits.ts FLOW_AUTOMATIONS_LIMITS
-- ─────────────────────────────────────────────────────────────────────────────

-- ── Seção A: Estender plan_resource_limit para 'flow_automations' ─────────────
-- A função existente (migration 098) é IMMUTABLE + LANGUAGE sql, portanto
-- CREATE OR REPLACE substitui atomicamente sem perda de dados.
CREATE OR REPLACE FUNCTION public.plan_resource_limit(
  p_plan     TEXT,
  p_resource TEXT
) RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN p_resource = 'email_configs' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 2
        WHEN 'pro'      THEN 5
        WHEN 'business' THEN 10
        ELSE 1
      END
    WHEN p_resource = 'whatsapp_instances' THEN
      CASE p_plan
        WHEN 'inicial'  THEN 1
        WHEN 'pro'      THEN 3
        WHEN 'business' THEN 5
        ELSE 0
      END
    WHEN p_resource = 'flow_automations' THEN
      CASE p_plan
        WHEN 'basico'   THEN 1
        WHEN 'inicial'  THEN 5
        WHEN 'pro'      THEN 10
        WHEN 'business' THEN 25
        ELSE 1  -- fallback conservador
      END
    ELSE 0
  END;
$$;

-- ── Seção B: Função do trigger BEFORE INSERT ───────────────────────────────────
-- SECURITY DEFINER SET search_path = public: executa com permissões do owner,
-- resolve o schema correto mesmo com search_path adulterado.
-- FOR SHARE no SELECT de organizations: serializa INSERTs concorrentes,
-- elimina race condition onde dois usuários criam o flow N ao mesmo tempo.
-- IF v_plan IS NULL THEN RETURN NEW: não bloqueia orgs em criação simultânea
-- (race condition de signup onde organizations ainda não tem plano definido).
CREATE OR REPLACE FUNCTION public.enforce_flow_automations_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_plan  text;
  v_count integer;
  v_limit integer;
BEGIN
  SELECT o.plan INTO v_plan
  FROM public.organizations o
  WHERE o.id = NEW.org_id
  FOR SHARE;

  IF v_plan IS NULL THEN
    RETURN NEW;
  END IF;

  v_limit := plan_resource_limit(v_plan, 'flow_automations');

  SELECT COUNT(*) INTO v_count
  FROM public.flow_automations
  WHERE org_id = NEW.org_id;

  IF v_count >= v_limit THEN
    RAISE EXCEPTION 'Limite de % Fluxo(s) PLUS atingido para o plano %', v_limit, v_plan
      USING ERRCODE = 'check_violation',
            HINT    = 'plan_limit_exceeded:flow_automations';
  END IF;

  RETURN NEW;
END;
$$;

-- ── Seção C: Criar trigger (idempotente) ──────────────────────────────────────
DROP TRIGGER IF EXISTS trg_enforce_flow_automations_limit ON public.flow_automations;

CREATE TRIGGER trg_enforce_flow_automations_limit
  BEFORE INSERT ON public.flow_automations
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_flow_automations_limit();
```

Salvar em `supabase/migrations/230_flow_automations_plan_limit.sql`.

- [ ] **Step 2: Verificar que a migration está sintaticamente correta**

Execute localmente (se tiver Supabase CLI com db local):
```bash
supabase db reset --local
```

Ou valide que o arquivo existe e está com a sintaxe correta antes do deploy:
```bash
cat supabase/migrations/230_flow_automations_plan_limit.sql | head -20
```
Expected: primeiras linhas com o header de comentário + `CREATE OR REPLACE FUNCTION`.

- [ ] **Step 3: Fazer deploy da migration em produção**

```bash
supabase db push
```

Expected output: migration `230_flow_automations_plan_limit` aplicada sem erros.

- [ ] **Step 4: Verificar trigger criado em produção via SQL Editor**

No Supabase Studio / SQL Editor, executar:
```sql
SELECT trigger_name, event_manipulation, action_timing
FROM information_schema.triggers
WHERE event_object_table = 'flow_automations'
  AND trigger_schema = 'public';
```

Expected: linha com `trg_enforce_flow_automations_limit | INSERT | BEFORE`.

Verificar também que `plan_resource_limit('basico', 'flow_automations')` retorna 1:
```sql
SELECT
  plan_resource_limit('basico', 'flow_automations')  AS basico,
  plan_resource_limit('inicial', 'flow_automations') AS inicial,
  plan_resource_limit('pro', 'flow_automations')     AS pro,
  plan_resource_limit('business', 'flow_automations') AS business;
```
Expected: `1 | 5 | 10 | 25`.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/230_flow_automations_plan_limit.sql
git commit -m "feat(db): trigger BEFORE INSERT para limites de Fluxos PLUS por plano"
```

---

### Task 2: `_shared/plan-limits.ts` — Constantes compartilhadas para Edge Functions

**Files:**
- Create: `supabase/functions/_shared/plan-limits.ts`

- [ ] **Step 1: Criar o arquivo com as constantes**

```typescript
// Limites de Fluxos PLUS por plano.
// IMPORTANTE: manter em sync com:
//   - migration 230_flow_automations_plan_limit.sql
//   - src/contexts/OrgContext.tsx FLOW_AUTOMATIONS_LIMITS
export const FLOW_AUTOMATIONS_LIMITS: Record<string, number> = {
  basico: 1,
  inicial: 5,
  pro: 10,
  business: 25,
}
```

Salvar em `supabase/functions/_shared/plan-limits.ts`.

- [ ] **Step 2: Commit**

```bash
git add supabase/functions/_shared/plan-limits.ts
git commit -m "feat(edge): arquivo de constantes compartilhadas de limites de plano"
```

---

### Task 3: OrgContext — Expor limite de Fluxos PLUS

**Files:**
- Modify: `src/contexts/OrgContext.tsx`

- [ ] **Step 1: Adicionar constante FLOW_AUTOMATIONS_LIMITS após MONITOR_LIMITS (linha 26)**

Localizar:
```typescript
const MONITOR_LIMITS: Record<Plan, number> = { basico: 1, inicial: 3, pro: 10, business: 9999 }
```

Substituir por:
```typescript
const MONITOR_LIMITS: Record<Plan, number> = { basico: 1, inicial: 3, pro: 10, business: 9999 }
// Fluxos PLUS — automações visuais. Manter em sync com migration 230 e _shared/plan-limits.ts
const FLOW_AUTOMATIONS_LIMITS: Record<Plan, number> = { basico: 1, inicial: 5, pro: 10, business: 25 }
```

- [ ] **Step 2: Adicionar `flowAutomationsLimit: number` na interface OrgContextValue**

Localizar no interface `OrgContextValue`:
```typescript
  memberLimit: number        // limite de membros para o plano atual
}
```

Substituir por:
```typescript
  memberLimit: number        // limite de membros para o plano atual
  flowAutomationsLimit: number // limite de Fluxos PLUS para o plano atual
}
```

- [ ] **Step 3: Derivar flowAutomationsLimit junto com os outros limites (após linha ~244)**

Localizar:
```typescript
  const memberLimit = MEMBER_LIMITS[plan]
```

Substituir por:
```typescript
  const memberLimit = MEMBER_LIMITS[plan]
  const flowAutomationsLimit = FLOW_AUTOMATIONS_LIMITS[plan]
```

- [ ] **Step 4: Adicionar flowAutomationsLimit ao valor do context Provider**

Localizar no Provider value (após `memberLimit,`):
```typescript
      memberLimit,
    }}>
```

Substituir por:
```typescript
      memberLimit,
      flowAutomationsLimit,
    }}>
```

- [ ] **Step 5: Verificar TypeScript compila sem erros**

```bash
npx tsc --noEmit
```

Expected: sem output (zero erros).

- [ ] **Step 6: Commit**

```bash
git add src/contexts/OrgContext.tsx
git commit -m "feat(context): expor flowAutomationsLimit derivado do plano atual"
```

---

### Task 4: FlowAutomationsList — UX de limite + tratamento de erro

**Files:**
- Modify: `src/components/features/flow-editor/FlowAutomationsList.tsx`

- [ ] **Step 1: Importar flowAutomationsLimit e isAdmin do OrgContext**

Localizar:
```typescript
  const { org, profile } = useOrg()
```

Substituir por:
```typescript
  const { org, profile, flowAutomationsLimit, isAdmin } = useOrg()
```

- [ ] **Step 2: Derivar isAtFlowLimit após a query de flows**

Localizar (após o `useQuery` de flows, por volta da linha 75):
```typescript
  const [showCreate, setShowCreate] = useState(false)
```

Adicionar antes dessa linha:
```typescript
  const isAtFlowLimit = flows.length >= flowAutomationsLimit
  const [showCreate, setShowCreate] = useState(false)
```

- [ ] **Step 3: Atualizar onError da mutation createFlow para parsear o hint do trigger**

Localizar:
```typescript
    onError: () => toast.error('Erro ao criar fluxo'),
```

Substituir por:
```typescript
    onError: (error: unknown) => {
      const pgError = error as { hint?: string }
      if (pgError?.hint === 'plan_limit_exceeded:flow_automations') {
        toast.error(
          isAdmin
            ? `Limite de ${flowAutomationsLimit} Fluxo(s) PLUS atingido. Faça upgrade do plano.`
            : `Limite de Fluxos PLUS atingido. Peça ao administrador para fazer upgrade.`
        )
        return
      }
      toast.error('Erro ao criar fluxo')
    },
```

- [ ] **Step 4: Atualizar o cabeçalho para mostrar uso atual e badge de upgrade**

Localizar o bloco do header (começa em `{/* Header */}`):
```tsx
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <LightningIcon weight="fill" className="text-violet-600" size={20} />
          <h2 className="text-lg font-semibold text-slate-800">Fluxos PLUS</h2>
          <span className="text-xs bg-violet-100 text-violet-700 px-2 py-0.5 rounded-full font-medium">
            {flows.length}
          </span>
        </div>
        <button
          onClick={() => setShowCreate(v => !v)}
          className="flex items-center gap-1.5 bg-violet-600 hover:bg-violet-700 text-white text-sm font-medium px-3 py-1.5 rounded-lg transition-colors"
        >
          <Plus size={15} weight="bold" />
          Novo Fluxo
        </button>
      </div>
```

Substituir por:
```tsx
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 flex-wrap">
          <LightningIcon weight="fill" className="text-violet-600" size={20} />
          <h2 className="text-lg font-semibold text-slate-800">Fluxos PLUS</h2>
          <span className="text-xs bg-violet-100 text-violet-700 px-2 py-0.5 rounded-full font-medium">
            {flows.length}/{flowAutomationsLimit}
          </span>
          {isAtFlowLimit && (
            isAdmin ? (
              <a
                href="/billing"
                className="text-xs bg-amber-100 text-amber-700 border border-amber-200 px-2 py-0.5 rounded-full font-medium hover:bg-amber-200 transition-colors"
              >
                Fazer upgrade
              </a>
            ) : (
              <span className="text-xs bg-amber-100 text-amber-700 border border-amber-200 px-2 py-0.5 rounded-full font-medium">
                Limite atingido
              </span>
            )
          )}
        </div>
        <button
          onClick={() => setShowCreate(v => !v)}
          disabled={isAtFlowLimit}
          title={isAtFlowLimit ? `Limite de ${flowAutomationsLimit} fluxo(s) atingido para o seu plano` : undefined}
          className="flex items-center gap-1.5 bg-violet-600 hover:bg-violet-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-medium px-3 py-1.5 rounded-lg transition-colors"
        >
          <Plus size={15} weight="bold" />
          Novo Fluxo
        </button>
      </div>
```

- [ ] **Step 5: Verificar TypeScript compila sem erros**

```bash
npx tsc --noEmit
```

Expected: sem output.

- [ ] **Step 6: Commit**

```bash
git add src/components/features/flow-editor/FlowAutomationsList.tsx
git commit -m "feat(ui): UX de limite de Fluxos PLUS — botão desabilitado, badge de upgrade, toast amigável"
```

---

### Task 5: stripe-webhook — Desativar flows excedentes no downgrade

**Files:**
- Modify: `supabase/functions/stripe-webhook/index.ts`

- [ ] **Step 1: Adicionar import de FLOW_AUTOMATIONS_LIMITS no topo do arquivo**

Localizar (linha 1, logo após os imports existentes):
```typescript
import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { reportToSentry } from '../_shared/sentry-report.ts'
```

Substituir por:
```typescript
import Stripe from 'https://esm.sh/stripe@17?target=deno'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { reportToSentry } from '../_shared/sentry-report.ts'
import { FLOW_AUTOMATIONS_LIMITS } from '../_shared/plan-limits.ts'
```

- [ ] **Step 2: Adicionar lógica de desativação de flows no handler customer.subscription.updated**

Localizar o bloco de envio de email na troca de plano:
```typescript
      // Email de troca de plano (upgrade/downgrade) — só quando o plano mudou de fato
      if (planChanged) {
        const direction = (PLAN_RANK[plan] ?? 0) > (PLAN_RANK[prevPlan!] ?? 0) ? 'upgrade' : 'downgrade'
        await sendTransactionalEmail('plan_change', {
          org_id: existing.org_id,
          from_plan: prevPlan,
          to_plan: plan,
          direction,
          current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
        })
      }
```

Substituir por:
```typescript
      // Email de troca de plano (upgrade/downgrade) — só quando o plano mudou de fato
      if (planChanged) {
        const direction = (PLAN_RANK[plan] ?? 0) > (PLAN_RANK[prevPlan!] ?? 0) ? 'upgrade' : 'downgrade'

        // Downgrade: desativar flows excedentes para respeitar o novo limite.
        // Desativa (não deleta) — dados e histórico preservados, flow pode ser reativado ao fazer upgrade.
        // Isolation: WHERE org_id garante que nunca toca flows de outras orgs (service_role bypassa RLS).
        if (direction === 'downgrade') {
          const newFlowLimit = FLOW_AUTOMATIONS_LIMITS[plan] ?? 1
          const { data: activeFlows } = await supabase
            .from('flow_automations')
            .select('id')
            .eq('org_id', existing.org_id)
            .eq('enabled', true)
            .order('created_at', { ascending: true })  // mais antigos desabilitados primeiro

          const excessCount = (activeFlows?.length ?? 0) - newFlowLimit
          if (excessCount > 0) {
            const toDisable = activeFlows!.slice(0, excessCount)
            const { error: disableErr } = await supabase
              .from('flow_automations')
              .update({ enabled: false })
              .in('id', toDisable.map((f: { id: string }) => f.id))
            if (disableErr) {
              console.error(`[stripe-webhook] falha ao desativar flows excedentes no downgrade:`, disableErr)
            } else {
              console.log(`[stripe-webhook] downgrade: ${excessCount} flows desativados em ${existing.org_id} (novo limite: ${newFlowLimit})`)
            }
          }
        }

        await sendTransactionalEmail('plan_change', {
          org_id: existing.org_id,
          from_plan: prevPlan,
          to_plan: plan,
          direction,
          current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
        })
      }
```

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/stripe-webhook/index.ts
git commit -m "feat(webhook): desativar flows excedentes no downgrade de plano"
```

- [ ] **Step 4: Deploy da Edge Function atualizada**

```bash
supabase functions deploy stripe-webhook
```

Expected: `stripe-webhook deployed`.

---

### Task 6: Landing.tsx — Fluxos PLUS na seção de preços públicos

**Files:**
- Modify: `src/pages/Landing.tsx`

- [ ] **Step 1: Adicionar Fluxos PLUS ao array features do plano Básico**

Localizar dentro do plano Básico (features array):
```typescript
      { text: 'WhatsApp não incluído', included: false },
      { text: 'Qualificação automática por IA', included: false },
      { text: 'Agendamento de campanhas', included: false },
```

Adicionar antes de `{ text: 'WhatsApp não incluído'...`:
```typescript
      { text: '1 Fluxo PLUS (automação visual)', included: true },
```

Resultado final do trecho:
```typescript
      { text: 'Pipeline Kanban', included: true },
      { text: 'Export CSV de leads', included: true },
      { text: 'Dedup automático por Google Maps ID', included: true },
      { text: '1 usuário (somente admin)', included: true },
      { text: '1 Fluxo PLUS (automação visual)', included: true },
      { text: 'WhatsApp não incluído', included: false },
      { text: 'Qualificação automática por IA', included: false },
      { text: 'Agendamento de campanhas', included: false },
```

- [ ] **Step 2: Adicionar Fluxos PLUS ao array features do plano Starter**

Localizar dentro do plano Starter, após a última feature included:
```typescript
      { text: 'Pacotes extras de leads sob demanda', included: true },
      { text: 'Agendamento de campanhas', included: false },
      { text: 'Suporte prioritário', included: false },
```

Adicionar antes de `{ text: 'Agendamento de campanhas'...`:
```typescript
      { text: '5 Fluxos PLUS (automações visuais)', included: true },
```

Resultado final do trecho:
```typescript
      { text: 'Pacotes extras de leads sob demanda', included: true },
      { text: '5 Fluxos PLUS (automações visuais)', included: true },
      { text: 'Agendamento de campanhas', included: false },
      { text: 'Suporte prioritário', included: false },
```

- [ ] **Step 3: Adicionar Fluxos PLUS ao array features do plano Pro**

Localizar dentro do plano Pro, antes de `{ text: 'Suporte prioritário'...`:
```typescript
      { text: 'Pacotes extras de leads sob demanda', included: true },
      { text: 'Suporte prioritário', included: true },
```

Adicionar antes de `{ text: 'Pacotes extras...`:
```typescript
      { text: '10 Fluxos PLUS (automações visuais)', included: true },
```

Resultado final do trecho:
```typescript
      { text: 'Dashboard e analytics avançados', included: true },
      { text: 'Até 10 usuários na equipe', included: true },
      { text: '10 Fluxos PLUS (automações visuais)', included: true },
      { text: 'Pacotes extras de leads sob demanda', included: true },
      { text: 'Suporte prioritário', included: true },
```

- [ ] **Step 4: Adicionar linha de Fluxos PLUS ao tableFeatures**

Localizar no `tableFeatures` array (linha ~307), após a linha de Radar:
```typescript
  { label: 'Radar de Oportunidades (monitores)', basico: '1', inicial: '3', pro: '10', business: 'Ilimitados' },
  { label: 'Conexões WhatsApp', basico: '—', inicial: '1', pro: '3', business: '5+' },
```

Adicionar após a linha de Radar:
```typescript
  { label: 'Fluxos PLUS (automações visuais)', basico: '1', inicial: '5', pro: '10', business: '25' },
```

Resultado final do trecho:
```typescript
  { label: 'Radar de Oportunidades (monitores)', basico: '1', inicial: '3', pro: '10', business: 'Ilimitados' },
  { label: 'Fluxos PLUS (automações visuais)', basico: '1', inicial: '5', pro: '10', business: '25' },
  { label: 'Conexões WhatsApp', basico: '—', inicial: '1', pro: '3', business: '5+' },
```

- [ ] **Step 5: Verificar build sem erros**

```bash
npx tsc --noEmit
```

Expected: sem output.

- [ ] **Step 6: Commit**

```bash
git add src/pages/Landing.tsx
git commit -m "feat(landing): adicionar Fluxos PLUS às features e tabela comparativa de planos"
```

---

### Task 7: Billing.tsx — Fluxos PLUS nas features in-app e tabela comparativa

**Files:**
- Modify: `src/pages/Billing.tsx`

- [ ] **Step 1: Adicionar Fluxos PLUS às features do plano Básico (in-app)**

Localizar dentro do plano `basico` no array `plans` de Billing.tsx (por volta da linha 108):
```typescript
      { icon: ShieldCheck, text: 'Dedup inteligente por Place ID' },
      { icon: Headset, text: 'Suporte por e-mail' },
      { icon: WhatsappLogo, text: 'WhatsApp não incluído', disabled: true },
```

Adicionar após `{ icon: Headset...`:
```typescript
      { icon: Lightning, text: '1 Fluxo PLUS (automação visual)' },
```

Resultado final:
```typescript
      { icon: ShieldCheck, text: 'Dedup inteligente por Place ID' },
      { icon: Headset, text: 'Suporte por e-mail' },
      { icon: Lightning, text: '1 Fluxo PLUS (automação visual)' },
      { icon: WhatsappLogo, text: 'WhatsApp não incluído', disabled: true },
```

- [ ] **Step 2: Adicionar Fluxos PLUS às features do plano Starter (in-app)**

Localizar dentro do plano `inicial` em Billing.tsx, após `{ icon: Headset...`:
```typescript
      { icon: Headset, text: 'Suporte por e-mail' },
    ],
  },
  {
    key: 'pro',
```

Adicionar antes do fechamento do array `features`:
```typescript
      { icon: Lightning, text: '5 Fluxos PLUS (automações visuais)' },
      { icon: Headset, text: 'Suporte por e-mail' },
    ],
```

Resultado final (o array features do Starter termina com):
```typescript
      { icon: Lightning, text: '5 Fluxos PLUS (automações visuais)' },
      { icon: Headset, text: 'Suporte por e-mail' },
    ],
  },
  {
    key: 'pro',
```

- [ ] **Step 3: Adicionar Fluxos PLUS às features do plano Pro (in-app)**

Localizar dentro do plano `pro` em Billing.tsx, após `{ icon: ChartBar...`:
```typescript
      { icon: ChartBar, text: 'Analytics avançados' },
      { icon: Headset, text: 'Suporte prioritário' },
    ],
  },
  {
    key: 'business',
```

Adicionar antes de `{ icon: Headset...`:
```typescript
      { icon: Lightning, text: '10 Fluxos PLUS (automações visuais)' },
```

Resultado final:
```typescript
      { icon: ChartBar, text: 'Analytics avançados' },
      { icon: Lightning, text: '10 Fluxos PLUS (automações visuais)' },
      { icon: Headset, text: 'Suporte prioritário' },
```

- [ ] **Step 4: Adicionar Fluxos PLUS às features do plano Business (in-app)**

Localizar dentro do plano `business` em Billing.tsx, após `{ icon: ChartBar...`:
```typescript
      { icon: ChartBar, text: 'Analytics exclusivos' },
      { icon: UsersThree, text: 'Onboarding dedicado' },
```

Adicionar antes de `{ icon: UsersThree...`:
```typescript
      { icon: Lightning, text: '25 Fluxos PLUS (automações visuais)' },
```

Resultado final:
```typescript
      { icon: ChartBar, text: 'Analytics exclusivos' },
      { icon: Lightning, text: '25 Fluxos PLUS (automações visuais)' },
      { icon: UsersThree, text: 'Onboarding dedicado' },
```

- [ ] **Step 5: Adicionar linha de Fluxos PLUS ao tableRows**

Localizar no `tableRows` array (linha ~222), após a linha de Radar:
```typescript
  { label: 'Radar de Oportunidades (monitores)', basico: '1', inicial: '3', pro: '10', business: 'Ilimitados' },
  { label: 'Conexões WhatsApp', basico: '—', inicial: '1', pro: '3', business: '5+' },
```

Adicionar após a linha de Radar:
```typescript
  { label: 'Fluxos PLUS (automações visuais)', basico: '1', inicial: '5', pro: '10', business: '25' },
```

Resultado final:
```typescript
  { label: 'Radar de Oportunidades (monitores)', basico: '1', inicial: '3', pro: '10', business: 'Ilimitados' },
  { label: 'Fluxos PLUS (automações visuais)', basico: '1', inicial: '5', pro: '10', business: '25' },
  { label: 'Conexões WhatsApp', basico: '—', inicial: '1', pro: '3', business: '5+' },
```

- [ ] **Step 6: Verificar TypeScript compila sem erros**

```bash
npx tsc --noEmit
```

Expected: sem output.

- [ ] **Step 7: Commit**

```bash
git add src/pages/Billing.tsx
git commit -m "feat(billing): adicionar Fluxos PLUS às features e tabela comparativa de planos"
```

---

### Task 8: PlanChangeNotification.tsx — UPGRADE_FEATURES e DOWNGRADE_LOST

**Files:**
- Modify: `src/components/PlanChangeNotification.tsx`

- [ ] **Step 1: Adicionar Lightning ao import de @phosphor-icons/react**

Localizar o bloco de imports de phosphor-icons (linha ~3):
```typescript
import {
  MapPin,
  WhatsappLogo,
  Sparkle,
  CalendarBlank,
  EnvelopeSimple,
  UsersThree,
  Headset,
  ShieldCheck,
  ChartBar,
  ArrowRight,
  X,
  CheckCircle,
  Warning,
  Broadcast,
} from '@phosphor-icons/react'
```

Substituir por:
```typescript
import {
  MapPin,
  WhatsappLogo,
  Sparkle,
  CalendarBlank,
  EnvelopeSimple,
  UsersThree,
  Headset,
  ShieldCheck,
  ChartBar,
  ArrowRight,
  X,
  CheckCircle,
  Warning,
  Broadcast,
  Lightning,
} from '@phosphor-icons/react'
```

- [ ] **Step 2: Adicionar Fluxos PLUS ao UPGRADE_FEATURES de `inicial`, `pro` e `business`**

Localizar dentro de `UPGRADE_FEATURES`:
```typescript
  inicial: [
    { icon: WhatsappLogo,   text: '1 conexão WhatsApp incluída' },
```

Adicionar Lightning como primeira feature do `inicial`:
```typescript
  inicial: [
    { icon: Lightning,      text: '5 Fluxos PLUS — automações visuais' },
    { icon: WhatsappLogo,   text: '1 conexão WhatsApp incluída' },
```

Localizar dentro de `UPGRADE_FEATURES`:
```typescript
  pro: [
    { icon: MapPin,         text: '1.300 leads/mês via Google Maps' },
```

Adicionar Lightning como primeira feature do `pro`:
```typescript
  pro: [
    { icon: Lightning,      text: '10 Fluxos PLUS — automações visuais' },
    { icon: MapPin,         text: '1.300 leads/mês via Google Maps' },
```

Localizar dentro de `UPGRADE_FEATURES`:
```typescript
  business: [
    { icon: MapPin,       text: 'Volume customizado de leads' },
```

Adicionar Lightning como primeira feature do `business`:
```typescript
  business: [
    { icon: Lightning,    text: '25 Fluxos PLUS — automações visuais' },
    { icon: MapPin,       text: 'Volume customizado de leads' },
```

- [ ] **Step 3: Adicionar Fluxos PLUS ao DOWNGRADE_LOST de `basico` e `inicial`**

Localizar dentro de `DOWNGRADE_LOST`:
```typescript
  basico: [],
```

Substituir por:
```typescript
  basico: [
    { icon: Lightning,    text: 'Fluxos PLUS reduzidos para 1 (excedentes pausados)' },
  ],
```

Localizar dentro de `DOWNGRADE_LOST`:
```typescript
  inicial: [
    { icon: WhatsappLogo,   text: 'Conexão WhatsApp (removida)' },
```

Adicionar Lightning como primeira item do `inicial`:
```typescript
  inicial: [
    { icon: Lightning,      text: 'Fluxos PLUS reduzidos para 5 (excedentes pausados)' },
    { icon: WhatsappLogo,   text: 'Conexão WhatsApp (removida)' },
```

- [ ] **Step 4: Verificar TypeScript compila sem erros**

```bash
npx tsc --noEmit
```

Expected: sem output.

- [ ] **Step 5: Commit**

```bash
git add src/components/PlanChangeNotification.tsx
git commit -m "feat(ui): mencionar Fluxos PLUS nos cards de upgrade/downgrade de plano"
```

---

### Task 9: transactional-templates.ts — Email de troca de plano menciona flows

**Files:**
- Modify: `supabase/functions/_shared/transactional-templates.ts`

- [ ] **Step 1: Adicionar constante PLAN_FLOW_LIMITS após PLAN_LEADS**

Localizar (linha ~31):
```typescript
const PLAN_LEADS: Record<string, string> = {
  basico: '200',
  inicial: '450',
  pro: '1.300',
  business: 'customizado',
}
```

Adicionar após esse bloco:
```typescript
const PLAN_FLOW_LIMITS: Record<string, string> = {
  basico: '1',
  inicial: '5',
  pro: '10',
  business: '25',
}
```

- [ ] **Step 2: Atualizar o bloco `extra` do upgrade para mencionar flows**

Localizar:
```typescript
  const extra = isUp
    ? `<table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;margin:0 0 24px">
        <tr><td style="padding:14px 18px">
          <p style="margin:0;color:#166534;font-size:13px;font-weight:700">✓ Novos recursos já liberados</p>
          <p style="margin:4px 0 0;color:#15803d;font-size:12px">Seu limite de leads, conexões de WhatsApp, contas de e-mail e <strong>monitores do Radar de Oportunidades</strong> foram ampliados conforme o plano ${toLabel}.</p>
        </td></tr>
       </table>`
```

Substituir por:
```typescript
  const toFlows = PLAN_FLOW_LIMITS[opts.toPlan] ?? '—'
  const extra = isUp
    ? `<table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;margin:0 0 24px">
        <tr><td style="padding:14px 18px">
          <p style="margin:0;color:#166534;font-size:13px;font-weight:700">✓ Novos recursos já liberados</p>
          <p style="margin:4px 0 0;color:#15803d;font-size:12px">Seu limite de leads, conexões de WhatsApp, contas de e-mail, <strong>monitores do Radar de Oportunidades</strong> e <strong>Fluxos PLUS (${toFlows} fluxos)</strong> foram ampliados conforme o plano ${toLabel}.</p>
        </td></tr>
       </table>`
```

- [ ] **Step 3: Atualizar o bloco `extra` do downgrade para mencionar flows**

Localizar:
```typescript
    : `<table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fffbeb;border:1px solid #fde68a;border-radius:12px;margin:0 0 24px">
        <tr><td style="padding:14px 18px">
          <p style="margin:0;color:#92400e;font-size:13px;font-weight:700">Atenção aos novos limites</p>
          <p style="margin:4px 0 0;color:#b45309;font-size:12px">Os limites do plano ${toLabel} passam a valer agora. Se você estiver acima do novo limite de leads, a captura fica pausada até o próximo ciclo — seus dados continuam preservados.</p>
        </td></tr>
       </table>`
```

Substituir por:
```typescript
    : `<table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#fffbeb;border:1px solid #fde68a;border-radius:12px;margin:0 0 24px">
        <tr><td style="padding:14px 18px">
          <p style="margin:0;color:#92400e;font-size:13px;font-weight:700">Atenção aos novos limites</p>
          <p style="margin:4px 0 0;color:#b45309;font-size:12px">Os limites do plano ${toLabel} passam a valer agora. Se você estiver acima do novo limite de leads, a captura fica pausada até o próximo ciclo. <strong>Fluxos PLUS: você passa a ter ${toFlows} fluxo(s) — os excedentes foram pausados automaticamente</strong> e podem ser reativados ao fazer upgrade. Seus dados continuam preservados.</p>
        </td></tr>
       </table>`
```

- [ ] **Step 4: Verificar sintaxe sem erros (Deno check se disponível)**

```bash
# Se Deno estiver instalado localmente
deno check supabase/functions/_shared/transactional-templates.ts
```

Se não tiver Deno local, verificar manualmente que:
- `PLAN_FLOW_LIMITS` está declarado antes de `planChangeTemplate()`
- `toFlows` está declarado antes do bloco `extra`
- As template strings têm aspas devidamente escapadas

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/transactional-templates.ts
git commit -m "feat(email): mencionar Fluxos PLUS nos emails de upgrade/downgrade de plano"
```

---

### Task 10: Deploy final e verificação end-to-end

**Files:** nenhum novo — apenas deploy e verificação

- [ ] **Step 1: Build de produção sem erros de TypeScript**

```bash
npx tsc --noEmit
```

Expected: zero output (zero erros).

- [ ] **Step 2: Verificar vite build**

```bash
npx vite build 2>&1 | tail -20
```

Expected: `built in Xs` sem erros.

- [ ] **Step 3: Deploy da Edge Function send-transactional-email (se necessário)**

Se `transactional-templates.ts` for importado por `send-transactional-email`, fazer deploy:
```bash
supabase functions deploy send-transactional-email
```

- [ ] **Step 4: Push para produção**

```bash
git push
```

- [ ] **Step 5: Verificar enforcement no banco (SQL Editor em produção)**

Logar como org no plano Básico (limite=1). Se já tiver 1 flow, tentar criar um segundo via SQL direto:
```sql
-- Substitua o org_id pelo ID real de uma org no plano Básico que já tem 1 flow
INSERT INTO flow_automations (org_id, name, created_by)
VALUES ('<org_id>', 'test_trigger_block', NULL);
```

Expected: `ERROR: Limite de 1 Fluxo(s) PLUS atingido para o plano basico` com HINT `plan_limit_exceeded:flow_automations`.

- [ ] **Step 6: Verificar UX no app**

Abrir `http://localhost:5173` (dev server), navegar para Automações > Fluxos PLUS.

Com plan=basico e 1 flow criado:
- [ ] Contador mostra "1/1 fluxos usados" no cabeçalho
- [ ] Botão "Novo Fluxo" está desabilitado (opacity reduzida)
- [ ] Hover no botão mostra tooltip "Limite de 1 fluxo(s) atingido..."
- [ ] Badge "Fazer upgrade" aparece (se isAdmin) ou "Limite atingido" (se member)
- [ ] Tentar criar via devtools (INSERT direto) retorna toast "Limite de Fluxos PLUS atingido..."

- [ ] **Step 7: Commit final se houver ajustes de última hora**

```bash
git add -p
git commit -m "fix: ajustes pós-verificação end-to-end de limites de Fluxos PLUS"
```

---

## Notas de Segurança para o Implementador

1. **Service role bypassa RLS** — todas as queries do stripe-webhook DEVEM ter `.eq('org_id', existing.org_id)` explícito. Nunca omitir.

2. **O trigger enforça no banco** — mesmo que o frontend permita (ex: bug de cache), o DB bloqueia com ERRCODE `check_violation` + HINT `plan_limit_exceeded:flow_automations`.

3. **FOR SHARE** no trigger previne race condition onde dois tabs/usuários tentam criar o Nth flow simultaneamente — apenas um passa.

4. **SECURITY DEFINER** na função do trigger garante que a busca em `organizations` usa as permissões do owner do schema, não do usuário que chamou o INSERT.

5. **Isolamento multi-tenant** no stripe-webhook: `.eq('org_id', existing.org_id)` está presente em todas as queries — service_role não tem RLS automático.
