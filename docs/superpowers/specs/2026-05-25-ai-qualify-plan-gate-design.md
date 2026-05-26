# Spec — Gate de Plano para Qualificação por IA

**Data:** 2026-05-25  
**Status:** Aprovado para implementação

---

## Contexto

A feature `ai_qualify_lead` (qualificação automática de leads via WhatsApp + OpenAI GPT-4o-mini) foi implementada sem restrição de plano — todas as orgs recebem o gatilho por padrão (migration 065). O objetivo é restringir essa feature aos planos **Pro** e **Business**, mantendo o Kanban funcional para o plano **Starter** (inicial) sem a IA.

---

## Decisão de Design

**Abordagem escolhida: Defense in Depth — 4 camadas independentes**

Nenhuma camada sozinha é suficiente. Todas operam em paralelo. Para burlar a proteção, um atacante precisaria comprometer simultaneamente todas as camadas.

| Camada | Onde | O que bloqueia |
|---|---|---|
| 1. RLS policy | Postgres (cliente) | INSERT/UPDATE de `ai_qualify_lead enabled=true` por anon key |
| 2. DB trigger Postgres | Postgres (servidor) | Downgrade → desabilita automaticamente no mesmo commit |
| 3. Runtime check | `trigger-processor` Edge Function | Lê `organizations.plan` do DB antes de chamar OpenAI |
| 4. UI locked state | `Automations.tsx` | UX — não é barreira de segurança, mas é honesta |

---

## Planos e Acesso

| Plano | `ai_qualify_lead` | Kanban | Automações gerais |
|---|---|---|---|
| `inicial` (Starter) | ❌ Bloqueado | ✅ Completo | ✅ Completo |
| `pro` | ✅ Ativo | ✅ Completo | ✅ Completo |
| `business` | ✅ Ativo | ✅ Completo | ✅ Completo |

---

## Arquitetura

### Camada 1 — RLS Policies (Postgres)

Duas políticas na tabela `public.triggers`:

**Política de INSERT:** rejeita qualquer inserção de trigger `ai_qualify_lead` com `enabled = true` quando o plano da org for `inicial`.

```sql
CREATE POLICY "triggers_ai_qualify_insert_plan_gate"
ON public.triggers FOR INSERT
WITH CHECK (
  action_type != 'ai_qualify_lead'
  OR enabled = false
  OR (SELECT plan FROM public.organizations WHERE id = org_id) IN ('pro', 'business')
);
```

**Política de UPDATE:** rejeita qualquer update que tente ativar `ai_qualify_lead` em org Starter.

```sql
CREATE POLICY "triggers_ai_qualify_update_plan_gate"
ON public.triggers FOR UPDATE
USING (true)
WITH CHECK (
  action_type != 'ai_qualify_lead'
  OR enabled = false
  OR (SELECT plan FROM public.organizations WHERE id = org_id) IN ('pro', 'business')
);
```

**Observação:** `trigger-processor` usa `SERVICE_ROLE_KEY` que bypassa RLS — por isso a Camada 3 é essencial.

---

### Camada 2 — Postgres Trigger em `organizations.plan`

Função e trigger que reagem **imediatamente** à mudança de plano:

```sql
CREATE OR REPLACE FUNCTION public.sync_ai_triggers_on_plan_change()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  -- Downgrade para Starter: desabilita ai_qualify_lead imediatamente
  IF NEW.plan = 'inicial' AND OLD.plan != 'inicial' THEN
    UPDATE public.triggers
    SET enabled = false
    WHERE org_id = NEW.id AND action_type = 'ai_qualify_lead';

  -- Upgrade para Pro/Business: reabilita gatilhos que foram desabilitados
  ELSIF NEW.plan IN ('pro', 'business') AND OLD.plan = 'inicial' THEN
    UPDATE public.triggers
    SET enabled = true
    WHERE org_id = NEW.id AND action_type = 'ai_qualify_lead';

    -- Notifica a org sobre a feature disponível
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

CREATE TRIGGER trg_sync_ai_triggers_on_plan_change
AFTER UPDATE OF plan ON public.organizations
FOR EACH ROW
WHEN (OLD.plan IS DISTINCT FROM NEW.plan)
EXECUTE FUNCTION public.sync_ai_triggers_on_plan_change();
```

---

### Camada 3 — Runtime check no `trigger-processor`

No início de `actionAiQualifyLead`, antes de qualquer operação custosa:

```typescript
// Verifica plano diretamente no banco — nunca confia em cache ou payload
const { data: org } = await supabase
  .from('organizations')
  .select('plan')
  .eq('id', lead.org_id)
  .single()

if (!org || !['pro', 'business'].includes(org.plan)) {
  console.log(`[ai_qualify_lead] plano '${org?.plan}' não autorizado — org ${lead.org_id}`)
  return
}
```

**Garantias:**
- Lê do banco no momento da execução — sem cache stale
- Usa `lead.org_id` (vem do banco, não do payload HTTP)
- Retorna silenciosamente — sem erro, sem retry, sem custo de API

---

### Camada 4 — UI (`Automations.tsx`)

**Estado visual para Starter:**
- Gatilho `ai_qualify_lead` visível na lista com badge `PRO` e ícone 🔒
- Toggle `disabled` — não pode ser ativado
- Botão "Fazer upgrade" → `/billing`
- Accordion desabilitado (não abre configurações)
- Ao tentar criar nova ação `ai_qualify_lead`: toast de bloqueio + link para `/billing`

**Fonte de dados:**
```typescript
const { org } = useOrg()
const isAiAllowed = org?.plan === 'pro' || org?.plan === 'business'
```

**`ACTION_CONFIG` com campo `plan`:**
```typescript
ai_qualify_lead: {
  label: 'Qualificação automática por IA',
  icon: Sparkle,
  color: 'text-violet-500',
  plan: 'pro',  // mínimo para usar a feature
}
```

Qualquer ação futura com `plan` definido recebe automaticamente o tratamento bloqueado.

---

## Fluxo de Dados

### Downgrade (Pro/Business → Starter)
```
Stripe webhook / Admin panel altera organizations.plan → 'inicial'
  └─ Postgres AFTER UPDATE trigger dispara no mesmo commit
       └─ UPDATE triggers SET enabled = false WHERE ai_qualify_lead AND org_id
            └─ UI: próximo render mostra toggle disabled + badge 🔒
            └─ Backend: runtime check impede execução mesmo se habilitado por erro
```

### Upgrade (Starter → Pro/Business)
```
Stripe webhook / Admin panel altera organizations.plan → 'pro'/'business'
  └─ Postgres AFTER UPDATE trigger dispara no mesmo commit
       └─ UPDATE triggers SET enabled = true WHERE ai_qualify_lead AND org_id
       └─ INSERT notification "🤖 Qualificação por IA disponível!"
            └─ UI: toggle ativo, badge some
            └─ Backend: runtime check permite execução
```

---

## Migration `066_ai_qualify_plan_gate.sql`

1. `UPDATE triggers SET enabled = false` para orgs Starter existentes
2. Criar função `sync_ai_triggers_on_plan_change()`
3. Criar trigger `trg_sync_ai_triggers_on_plan_change` em `organizations`
4. Criar RLS policy INSERT em `triggers`
5. Criar RLS policy UPDATE em `triggers`
6. Corrigir `seed_default_triggers`: só insere `ai_qualify_lead` se plano for Pro/Business

---

## Vetores de Ataque Cobertos

| Vetor | Camada que bloqueia |
|---|---|
| Toggle ativado no UI por Starter | Toggle `disabled` (UI) + RLS (DB) |
| INSERT direto via API Supabase (anon key) | RLS policy INSERT |
| UPDATE direto via API Supabase (anon key) | RLS policy UPDATE |
| Chamada com service key vazada | Runtime check lê plan do DB |
| JWT/localStorage manipulado com plano falso | Backend nunca usa JWT para verificar plano |
| Race condition: trigger executa entre downgrade e disable | Postgres trigger roda no mesmo commit |
| Prompt injection via mensagem do lead | Sanitização + delimitadores `<MSG>` já implementados |
| SSRF via payload do trigger | URL OpenAI hardcoded; `mediaUrl` validado no send-email |
| SQL injection nos parâmetros | Supabase client usa prepared statements; nenhum SQL raw com input do usuário |

---

## Arquivos Modificados

| Arquivo | Ação |
|---|---|
| `supabase/migrations/066_ai_qualify_plan_gate.sql` | Criar |
| `supabase/functions/trigger-processor/index.ts` | Modificar — adicionar plan check |
| `src/pages/Automations.tsx` | Modificar — locked state + upgrade CTA |
