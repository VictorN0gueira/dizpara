# Fluxos PLUS — Limites por Plano — Design Spec

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Limitar a quantidade de Fluxos PLUS por plano com enforcement inquebrável no banco, UX clara no frontend e menção em todos os pontos de venda (landing, billing, emails, upgrade/downgrade cards).

**Architecture:** DB Trigger BEFORE INSERT (enforcement inquebrável) + OrgContext (limite derivado do plano) + componentes React (UX) — seguindo o padrão existente de `email_configs` e `whatsapp_instances`.

**Tech Stack:** PostgreSQL trigger, Supabase Edge Function (stripe-webhook), React + TanStack Query, TypeScript.

---

## Limites por Plano

| Plano DB | Nome UI | Fluxos PLUS |
|----------|---------|-------------|
| basico   | Básico  | 1           |
| inicial  | Starter | 5           |
| pro      | Pro     | 10          |
| business | Business| 25          |

---

## Arquitetura de Segurança

### Camada 1 — DB Trigger BEFORE INSERT (enforcement inquebrável)

Nenhuma outra camada é suficiente sozinha. O trigger dispara em **todos** os caminhos de escrita: Supabase JS Client autenticado, service_role de Edge Functions, psql administrativo.

**Padrões de segurança obrigatórios (retirados do padrão migration 031):**
- `FOR SHARE` no SELECT de `organizations` → serializa leituras concorrentes, elimina race condition
- `SECURITY DEFINER SET search_path = public` → executa com permissões definidas, resolve schema correto
- `IF v_plan IS NULL THEN RETURN NEW` → não bloqueia orgs em criação (race condition de signup)
- `HINT = 'plan_limit_exceeded:flow_automations'` → frontend parseia por código, não por string frágil

### Camada 2 — RLS existente (isolamento multi-tenant)

`WITH CHECK (org_id = public.my_org_id())` em `flow_automations` já bloqueia forja de `org_id`. O trigger nunca recebe `org_id` de outra org.

### Camada 3 — Frontend UX (conveniência, não enforcement)

Botão desabilitado + badge de upgrade quando `flows.length >= flowAutomationsLimit`. Cache pode ficar stale brevemente — o banco bloqueia de qualquer forma.

---

## Arquivos Modificados / Criados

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

## Spec por Arquivo

### 1. `supabase/migrations/230_flow_automations_plan_limit.sql`

**Objetivo:** enforcement inquebrável de limite de flows por plano.

**Seção A — Estender `plan_resource_limit` para `flow_automations`:**

A função `plan_resource_limit(p_plan text, p_resource text)` existente (migration 098) deve ser atualizada para reconhecer `'flow_automations'`:
```sql
WHEN 'flow_automations' THEN
  CASE p_plan
    WHEN 'basico'   THEN 1
    WHEN 'inicial'  THEN 5
    WHEN 'pro'      THEN 10
    WHEN 'business' THEN 25
    ELSE 1  -- fallback conservador
  END
```

**Seção B — Função do trigger:**

```sql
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
  FOR SHARE;  -- serializa concorrência, elimina race condition

  IF v_plan IS NULL THEN
    RETURN NEW;  -- org ainda sendo criada, não bloquear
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

DROP TRIGGER IF EXISTS trg_enforce_flow_automations_limit ON public.flow_automations;

CREATE TRIGGER trg_enforce_flow_automations_limit
  BEFORE INSERT ON public.flow_automations
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_flow_automations_limit();
```

Migration deve ser idempotente: `CREATE OR REPLACE FUNCTION` + `DROP TRIGGER IF EXISTS`.

**Nota:** manter comentário `-- IMPORTANTE: manter em sync com src/contexts/OrgContext.tsx FLOW_AUTOMATIONS_LIMITS`.

---

### 2. `src/contexts/OrgContext.tsx`

**Objetivo:** expor limite por plano para componentes. Zero queries novas — sem latência extra.

**Adicionar constante** (junto com PLAN_LIMITS, MEMBER_LIMITS etc.):
```typescript
const FLOW_AUTOMATIONS_LIMITS: Record<Plan, number> = {
  basico: 1,
  inicial: 5,
  pro: 10,
  business: 25,
}
```

**Adicionar ao valor do contexto e ao tipo:**
```typescript
flowAutomationsLimit: number  // = FLOW_AUTOMATIONS_LIMITS[plan]
```

`flowAutomationsUsed` e `isAtFlowLimit` NÃO vão no OrgContext — são derivados localmente em `FlowAutomationsList` a partir do `flows.length` que já existe via TanStack Query. Isso evita qualquer query extra no carregamento inicial do app.

---

### 3. `src/components/features/flow-editor/FlowAutomationsList.tsx`

**Objetivo:** UX de limite + tratamento de erro amigável.

**Derivar localmente:**
```typescript
const { flowAutomationsLimit, isAdmin } = useOrg()
const isAtFlowLimit = flows.length >= flowAutomationsLimit
```

**Botão "Novo Fluxo":**
- `disabled={createFlow.isPending || isAtFlowLimit}`
- Quando `isAtFlowLimit`: `title="Você atingiu o limite de X fluxos do seu plano"`

**Banner de uso** (sempre visível quando flows.length > 0):
```tsx
<span className="text-xs text-slate-500">
  {flows.length}/{flowAutomationsLimit} fluxos usados
</span>
```

**Badge de upgrade** (visível apenas quando `isAtFlowLimit`):
- Se `isAdmin`: link para `/billing` com texto "Fazer upgrade"
- Se `!isAdmin`: texto "Peça ao administrador para fazer upgrade" (sem link)

**Tratamento de erro do trigger:**
```typescript
onError: (error: unknown) => {
  const pgError = error as { hint?: string; message?: string }
  if (pgError?.hint === 'plan_limit_exceeded:flow_automations') {
    toast.error('Limite de Fluxos PLUS atingido. ' + (isAdmin ? 'Faça upgrade do plano.' : 'Peça ao administrador para fazer upgrade.'))
    return
  }
  toast.error('Erro ao criar fluxo')
}
```

---

### 4. `supabase/functions/stripe-webhook/index.ts`

**Objetivo:** desativar flows excedentes no downgrade — evita que org no Básico rode 8 flows depois de fazer downgrade do Pro.

**Onde:** no handler de `customer.subscription.updated` ou equivalente, **após** atualizar `organizations.plan`, se o novo plano tem limite menor que o antigo:

```typescript
const newLimit = FLOW_AUTOMATIONS_LIMITS[newPlan]
const oldLimit = FLOW_AUTOMATIONS_LIMITS[oldPlan]

if (newLimit < oldLimit) {
  // Buscar todos os flows ativos ordenados do mais antigo ao mais novo
  const { data: activeFlows } = await supabase
    .from('flow_automations')
    .select('id')
    .eq('org_id', orgId)
    .eq('enabled', true)
    .order('created_at', { ascending: true })  // mais antigos = desabilitados primeiro

  const excessCount = (activeFlows?.length ?? 0) - newLimit
  if (excessCount > 0) {
    // Desabilitar os `excessCount` flows mais antigos (não deleta — dados preservados)
    const toDisable = activeFlows!.slice(0, excessCount)
    await supabase
      .from('flow_automations')
      .update({ enabled: false })
      .in('id', toDisable.map(f => f.id))
  }
}
```

`FLOW_AUTOMATIONS_LIMITS` deve ser uma constante compartilhada em `_shared/plan-limits.ts` (criar arquivo novo apenas com as constantes de limite, sem lógica).

---

### 5. `src/pages/Landing.tsx`

**Objetivo:** mencionar Fluxos PLUS na seção de pricing pública.

Adicionar linha no array `features` de cada plano (dentro da seção `id="pricing"`):

- Básico: `{ text: '1 Fluxo PLUS (automação visual)', included: true }`
- Starter: `{ text: '5 Fluxos PLUS (automações visuais)', included: true }`
- Pro: `{ text: '10 Fluxos PLUS (automações visuais)', included: true }`

Posição recomendada: após a linha de WhatsApp, antes de features mais avançadas.

---

### 6. `src/pages/Billing.tsx`

**Objetivo:** mencionar Fluxos PLUS na página de planos do app logado.

**Features de cada plano** (array `features` de cada `Plan` em `Billing.tsx`):
- Básico: `{ icon: Lightning, text: '1 Fluxo PLUS — automação visual' }`
- Starter: `{ icon: Lightning, text: '5 Fluxos PLUS — automações visuais' }`
- Pro: `{ icon: Lightning, text: '10 Fluxos PLUS — automações visuais' }`
- Business: `{ icon: Lightning, text: '25 Fluxos PLUS — automações visuais' }`

**Tabela comparativa** (`tableRows` / `tableFeatures` array):
Adicionar linha:
```typescript
{
  label: 'Fluxos PLUS (automações visuais)',
  basico: '1',
  inicial: '5',
  pro: '10',
  business: '25',
}
```

Usar ícone `Lightning` do `@phosphor-icons/react` (já importado no arquivo).

---

### 7. `src/components/PlanChangeNotification.tsx`

**Objetivo:** informar mudança na quantidade de Fluxos PLUS no upgrade/downgrade.

**`UPGRADE_FEATURES`** — adicionar por plano destino:
```typescript
inicial: [
  { icon: Lightning, text: '5 Fluxos PLUS — automações visuais' },
  // ...existentes
],
pro: [
  { icon: Lightning, text: '10 Fluxos PLUS — automações visuais' },
  // ...existentes
],
business: [
  { icon: Lightning, text: '25 Fluxos PLUS — automações visuais' },
  // ...existentes
],
```

**`DOWNGRADE_LOST`** — adicionar por plano destino (downgrade):
```typescript
basico: [
  { icon: Lightning, text: 'Fluxos PLUS reduzidos para 1 (excedentes pausados)' },
  // ...existentes
],
inicial: [
  { icon: Lightning, text: 'Fluxos PLUS reduzidos para 5 (excedentes pausados)' },
  // ...existentes
],
```

---

### 8. `supabase/functions/_shared/transactional-templates.ts`

**Objetivo:** mencionar Fluxos PLUS no email de troca de plano.

**`planChangeTemplate()`** — no bloco de lista de recursos alterados, adicionar linha de flows:

- Upgrade: *"Fluxos PLUS: de X para Y automações visuais disponíveis"*
- Downgrade: *"Fluxos PLUS: reduzidos para X. Seus fluxos existentes são preservados — novas criações ficam bloqueadas acima do limite."*

**`PLAN_FLOW_LIMITS`** — constante local no arquivo:
```typescript
const PLAN_FLOW_LIMITS: Record<string, number> = {
  basico: 1, inicial: 5, pro: 10, business: 25,
}
```

Usar nos dois blocos (upgrade e downgrade) para inserir o número correto.

---

## Segurança — Checklist de Validação

Antes de marcar como concluído:

- [ ] Trigger criado e testado com INSERT direto via psql (sem client JS)
- [ ] INSERT com service_role key também bloqueado pelo trigger
- [ ] Race condition testada: dois INSERTs simultâneos — apenas um passa
- [ ] Downgrade de Pro → Básico desativa flows excedentes no webhook
- [ ] Downgrade não deleta nenhum flow — apenas `enabled = false`
- [ ] Novo usuário no plano basico vê "1/1 fluxos usados" após criar o primeiro
- [ ] Upgrade imediato reflete novo limite (invalidação de cache + plano atualizado)
- [ ] Member sem permissão vê mensagem correta (sem link /billing)
- [ ] Erro do banco sobe como toast amigável, não genérico
- [ ] Migration idempotente: re-executar não causa erro

---

## Comportamento no Downgrade (decisão de produto documentada)

Flows **existentes** acima do novo limite são **desativados** (`enabled = false`) automaticamente pelo webhook Stripe — não deletados. O usuário mantém seus dados e histórico. Para reativar, deve fazer upgrade. Novos INSERTs ficam bloqueados pelo trigger até que o número de flows desça abaixo do limite.

Este comportamento é análogo ao das instâncias WhatsApp (migration `100_downgrade_deactivate_excess_instances.sql`).
