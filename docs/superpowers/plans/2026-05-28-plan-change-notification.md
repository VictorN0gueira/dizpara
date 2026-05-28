# Plan Change Notification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mostrar um card visual bonito e alinhado ao design system do DizPara quando o usuário troca de plano (upgrade ou downgrade), aproveitando o evento Realtime que já chega via OrgContext.

**Architecture:** OrgContext já recebe eventos Realtime de UPDATE em `organizations`; adicionamos um `prevPlanRef` para comparar o plano anterior com o novo e expor `planChangeEvent` + `dismissPlanChangeEvent` no contexto. Um componente independente `PlanChangeNotification` lê esse estado via `useOrg()` e renderiza via `createPortal` acima de tudo — modal centralizado para upgrade, card flutuante no canto inferior-direito para downgrade. O estado é puramente em memória: só aparece quando o Realtime dispara naquela sessão, nunca no carregamento da página.

**Tech Stack:** React 18, TypeScript, Phosphor Icons (`@phosphor-icons/react`), `react-dom/createPortal`, Tailwind CSS com tokens customizados do DizPara.

---

## Mapa de arquivos

| Arquivo | Ação | Responsabilidade |
|---------|------|-----------------|
| `src/contexts/OrgContext.tsx` | Modificar | Detectar mudança de plano via Realtime, expor `planChangeEvent` e `dismissPlanChangeEvent` |
| `src/components/PlanChangeNotification.tsx` | Criar | Renderizar modal de upgrade ou card de downgrade via portal |
| `src/main.tsx` | Modificar | Montar `<PlanChangeNotification />` dentro de `OrgProvider` |

---

## Task 1 — Estender OrgContext com detecção de mudança de plano

**Files:**
- Modify: `src/contexts/OrgContext.tsx`

- [ ] **Step 1: Ler o arquivo atual**

```bash
# Confirmar a estrutura antes de editar
head -60 src/contexts/OrgContext.tsx
```

- [ ] **Step 2: Adicionar tipo `PlanChangeEvent` e estados ao OrgContext**

Localizar a interface `OrgContextValue` (linha ~17) e adicionar dois campos no final, antes do `refetch`:

```typescript
// ANTES da linha "refetch: () => void":
planChangeEvent: { from: Plan; to: Plan } | null
dismissPlanChangeEvent: () => void
```

A interface completa fica:
```typescript
interface OrgContextValue {
  org: DbOrganization | null
  subscription: DbSubscription | null
  loading: boolean
  termsAccepted: boolean
  acceptTerms: () => Promise<void>
  leadsUsed: number
  leadsLimit: number
  extraLeads: number
  effectiveLeadsLimit: number
  leadsPercent: number
  leadsRemaining: number
  isOverLeadsLimit: boolean
  isNearLeadsLimit: boolean
  plan: Plan
  canUseWhatsApp: boolean
  whatsappLimit: number
  emailLimit: number
  cycleStart: Date | null
  cycleResetDate: Date | null
  daysUntilReset: number | null
  needsPlan: boolean
  isInGrace: boolean
  isOverdue: boolean
  graceDaysLeft: number
  planChangeEvent: { from: Plan; to: Plan } | null
  dismissPlanChangeEvent: () => void
  refetch: () => void
}
```

- [ ] **Step 3: Adicionar `prevPlanRef` e `planChangeEvent` ao corpo do provider**

Logo após as declarações de `useState` existentes (após linha `const [tick, setTick] = useState(0)`), adicionar:

```typescript
const prevPlanRef = React.useRef<Plan | undefined>(undefined)
const [planChangeEvent, setPlanChangeEvent] = useState<{ from: Plan; to: Plan } | null>(null)
```

- [ ] **Step 4: Inicializar `prevPlanRef` após o carregamento inicial**

Dentro da função `load()`, após a linha `setOrg(orgData ?? null)`, adicionar:

```typescript
// Inicializa ref com o plano carregado para que mudanças futuras via Realtime
// possam ser comparadas. Não dispara notificação no carregamento inicial.
if (orgData?.plan && prevPlanRef.current === undefined) {
  prevPlanRef.current = orgData.plan as Plan
}
```

- [ ] **Step 5: Detectar mudança de plano no handler Realtime**

Localizar o handler `.on('postgres_changes', { event: 'UPDATE', table: 'organizations' ...` (linha ~126) e substituir apenas o callback `(payload) => { setOrg(payload.new as DbOrganization) }` por:

```typescript
(payload) => {
  const newOrg = payload.new as DbOrganization
  const prevPlan = prevPlanRef.current
  const newPlan = newOrg.plan as Plan

  // Dispara notificação apenas quando o plano realmente muda
  // e o ref já foi inicializado (evita notificação no primeiro load)
  if (prevPlan !== undefined && newPlan && prevPlan !== newPlan) {
    setPlanChangeEvent({ from: prevPlan, to: newPlan })
  }

  prevPlanRef.current = newPlan
  setOrg(newOrg)
}
```

- [ ] **Step 6: Adicionar `dismissPlanChangeEvent` e expor no context value**

Após a declaração de `async function acceptTerms()`, adicionar:

```typescript
function dismissPlanChangeEvent() {
  setPlanChangeEvent(null)
}
```

No `return <OrgContext.Provider value={{ ... }}>`, adicionar antes de `refetch`:

```typescript
planChangeEvent,
dismissPlanChangeEvent,
```

- [ ] **Step 7: Verificar build sem erros**

```bash
npx tsc --noEmit 2>&1 | head -20
```

Expected: nenhum erro de tipo relacionado ao OrgContext.

- [ ] **Step 8: Commit**

```bash
git add src/contexts/OrgContext.tsx
git commit -m "feat(org): expor planChangeEvent via Realtime para notificação de troca de plano"
```

---

## Task 2 — Criar componente PlanChangeNotification

**Files:**
- Create: `src/components/PlanChangeNotification.tsx`

- [ ] **Step 1: Criar o arquivo**

Criar `src/components/PlanChangeNotification.tsx` com o conteúdo completo abaixo:

```tsx
import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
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
} from '@phosphor-icons/react'
import { useOrg } from '@/contexts/OrgContext'
import type { Plan } from '@/types/database'

// ─── Ordem dos planos para saber se é upgrade ou downgrade ───────────────────
const PLAN_ORDER: Record<Plan, number> = { inicial: 0, pro: 1, business: 2 }
const PLAN_LABEL: Record<Plan, string> = {
  inicial: 'Starter',
  pro: 'Pro',
  business: 'Business',
}

// ─── Features ganhas ao fazer upgrade PARA um plano ──────────────────────────
const UPGRADE_FEATURES: Record<Plan, { icon: React.ElementType; text: string }[]> = {
  inicial: [],
  pro: [
    { icon: MapPin,         text: '5.000 leads/mês via Google Maps' },
    { icon: WhatsappLogo,   text: '1 instância WhatsApp Business' },
    { icon: Sparkle,        text: 'Gerar mensagens com IA' },
    { icon: Sparkle,        text: 'Qualificação automática de leads por IA' },
    { icon: CalendarBlank,  text: 'Agendamento de campanhas' },
    { icon: EnvelopeSimple, text: '3 contas de e-mail SMTP' },
  ],
  business: [
    { icon: MapPin,       text: 'Volume customizado de leads' },
    { icon: WhatsappLogo, text: 'Múltiplas instâncias WhatsApp' },
    { icon: Sparkle,      text: 'Analytics exclusivos' },
    { icon: UsersThree,   text: 'Onboarding dedicado' },
    { icon: Headset,      text: 'Suporte 24/7 dedicado' },
    { icon: ShieldCheck,  text: 'SLA e contrato comercial' },
  ],
}

// ─── Features perdidas ao fazer downgrade DO plano ───────────────────────────
const DOWNGRADE_LOST: Record<Plan, { icon: React.ElementType; text: string }[]> = {
  inicial: [],
  pro: [
    { icon: WhatsappLogo,  text: 'WhatsApp Business' },
    { icon: Sparkle,       text: 'Gerar mensagens com IA' },
    { icon: Sparkle,       text: 'Qualificação automática por IA' },
    { icon: CalendarBlank, text: 'Agendamento de campanhas' },
    { icon: ChartBar,      text: 'Analytics avançados' },
  ],
  business: [
    { icon: WhatsappLogo, text: 'Múltiplas instâncias WhatsApp' },
    { icon: UsersThree,   text: 'Onboarding dedicado' },
    { icon: Headset,      text: 'Suporte 24/7 dedicado' },
    { icon: ShieldCheck,  text: 'SLA e contrato comercial' },
  ],
}

// ─── Componente principal ─────────────────────────────────────────────────────
export function PlanChangeNotification() {
  const { planChangeEvent, dismissPlanChangeEvent } = useOrg()
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const isUpgrade = planChangeEvent
    ? PLAN_ORDER[planChangeEvent.to] > PLAN_ORDER[planChangeEvent.from]
    : false

  // Auto-dismiss upgrade após 18 segundos (usuário feliz — pode dispensar sozinho)
  // Downgrade nunca auto-dispensa — usuário precisa ler
  useEffect(() => {
    if (!planChangeEvent || !isUpgrade) return
    timerRef.current = setTimeout(() => dismissPlanChangeEvent(), 18_000)
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [planChangeEvent, isUpgrade, dismissPlanChangeEvent])

  if (!planChangeEvent) return null

  return createPortal(
    isUpgrade
      ? <UpgradeModal event={planChangeEvent} onDismiss={dismissPlanChangeEvent} />
      : <DowngradeCard  event={planChangeEvent} onDismiss={dismissPlanChangeEvent} />,
    document.body,
  )
}

// ─── Modal de upgrade ─────────────────────────────────────────────────────────
function UpgradeModal({
  event,
  onDismiss,
}: {
  event: { from: Plan; to: Plan }
  onDismiss: () => void
}) {
  const features = UPGRADE_FEATURES[event.to]

  return (
    // Overlay
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.72)', backdropFilter: 'blur(8px)' }}
      onClick={(e) => { if (e.target === e.currentTarget) onDismiss() }}
    >
      {/* Modal */}
      <div
        className="relative w-full max-w-md overflow-hidden rounded-2xl"
        style={{
          background: 'hsl(240,87%,9%)',
          border: '1px solid hsla(240,87%,18%,0.8)',
          boxShadow: '0 25px 50px -12px rgba(0,0,0,0.6), 0 0 32px rgba(0,139,254,0.08)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Barra de gradiente topo */}
        <div
          className="h-[3px] w-full"
          style={{ background: 'linear-gradient(90deg, #0A0A93, #09C0E0, #BCE34F)' }}
        />

        {/* Header */}
        <div className="flex flex-col items-center px-6 pt-6 pb-4 text-center">
          {/* Badge de transição */}
          <div
            className="mb-4 inline-flex items-center gap-2 rounded-full px-3 py-[5px]"
            style={{
              background: 'hsl(240,87%,14%)',
              border: '1px solid hsl(240,87%,20%)',
            }}
          >
            <PlanChip plan={event.from} />
            <ArrowRight size={12} className="text-muted-foreground" />
            <PlanChip plan={event.to} />
          </div>

          <CheckCircle
            size={36}
            weight="fill"
            className="mb-2"
            style={{ color: '#09C0E0' }}
          />
          <h2 className="text-lg font-semibold text-foreground leading-tight">
            Bem-vindo ao {PLAN_LABEL[event.to]}!
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Seu plano foi atualizado. Todos os recursos estão liberados agora.
          </p>
        </div>

        {/* Lista de features */}
        {features.length > 0 && (
          <div className="px-6 pb-2">
            <p
              className="mb-2 text-[10px] font-semibold uppercase tracking-widest"
              style={{ color: 'hsl(220,15%,45%)' }}
            >
              O que você ganhou
            </p>
            <div className="space-y-[10px]">
              {features.map((f, i) => {
                const Icon = f.icon
                return (
                  <div key={i} className="flex items-center gap-3">
                    <span
                      className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg"
                      style={{ background: 'rgba(9,192,224,0.1)', color: '#09C0E0' }}
                    >
                      <Icon size={14} weight="fill" />
                    </span>
                    <span className="text-sm text-foreground">{f.text}</span>
                    {i === 0 && (
                      <span
                        className="ml-auto flex-shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                        style={{
                          background: 'rgba(9,192,224,0.15)',
                          border: '1px solid rgba(9,192,224,0.3)',
                          color: '#09C0E0',
                        }}
                      >
                        Novo
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="flex flex-col gap-2 px-6 py-5">
          <button
            onClick={onDismiss}
            className="w-full rounded-xl py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 active:opacity-80"
            style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
          >
            Explorar recursos
          </button>
          <button
            onClick={onDismiss}
            className="w-full rounded-xl py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            Fechar
          </button>
        </div>

        {/* Botão X */}
        <button
          onClick={onDismiss}
          className="absolute right-3 top-4 flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground"
          aria-label="Fechar"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  )
}

// ─── Card de downgrade ────────────────────────────────────────────────────────
function DowngradeCard({
  event,
  onDismiss,
}: {
  event: { from: Plan; to: Plan }
  onDismiss: () => void
}) {
  const lostFeatures = DOWNGRADE_LOST[event.from]

  return (
    <div
      className="fixed bottom-5 right-5 z-[9999] w-80 overflow-hidden rounded-2xl"
      style={{
        background: 'hsl(240,87%,9%)',
        border: '1px solid hsla(240,87%,18%,0.8)',
        boxShadow: '0 20px 40px -8px rgba(0,0,0,0.6), 0 0 24px rgba(0,0,0,0.3)',
      }}
    >
      {/* Barra âmbar topo */}
      <div
        className="h-[3px] w-full"
        style={{ background: 'linear-gradient(90deg, #92400e, #d97706, #fbbf24)' }}
      />

      <div className="p-5">
        {/* Header */}
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span
              className="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl"
              style={{ background: 'rgba(217,119,6,0.15)', color: '#d97706' }}
            >
              <Warning size={16} weight="fill" />
            </span>
            <div>
              <div className="mb-1 flex items-center gap-1.5">
                <PlanChip plan={event.from} />
                <ArrowRight size={10} className="text-muted-foreground" />
                <PlanChip plan={event.to} />
              </div>
              <p className="text-sm font-semibold text-foreground">Plano alterado</p>
              <p className="text-xs text-muted-foreground">
                Alguns recursos foram desativados
              </p>
            </div>
          </div>
          <button
            onClick={onDismiss}
            className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground"
            aria-label="Fechar"
          >
            <X size={12} />
          </button>
        </div>

        {/* Features perdidas */}
        {lostFeatures.length > 0 && (
          <div className="mb-4 space-y-2">
            <p
              className="text-[10px] font-semibold uppercase tracking-widest"
              style={{ color: 'hsl(220,15%,45%)' }}
            >
              Recursos desativados
            </p>
            {lostFeatures.map((f, i) => {
              const Icon = f.icon
              return (
                <div key={i} className="flex items-center gap-2.5">
                  <span className="text-red-400/80">
                    <X size={11} weight="bold" />
                  </span>
                  <Icon size={13} className="flex-shrink-0 text-muted-foreground" />
                  <span className="text-xs text-muted-foreground">{f.text}</span>
                </div>
              )
            })}
          </div>
        )}

        {/* Ações */}
        <div className="flex gap-2">
          <a
            href="/billing"
            className="flex-1 rounded-xl py-2 text-center text-xs font-semibold text-white transition-opacity hover:opacity-90"
            style={{ background: 'linear-gradient(135deg, #0A0A93, #008BFE)' }}
          >
            Reativar Pro
          </a>
          <button
            onClick={onDismiss}
            className="flex-1 rounded-xl border py-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            style={{ borderColor: 'hsl(240,87%,20%)' }}
          >
            Entendido
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Chip de plano ────────────────────────────────────────────────────────────
function PlanChip({ plan }: { plan: Plan }) {
  const styles: Record<Plan, { bg: string; color: string; border: string }> = {
    inicial: {
      bg: 'hsla(240,87%,18%,1)',
      color: 'hsl(220,15%,55%)',
      border: 'hsla(240,87%,22%,1)',
    },
    pro: {
      bg: 'rgba(9,192,224,0.12)',
      color: '#09C0E0',
      border: 'rgba(9,192,224,0.25)',
    },
    business: {
      bg: 'rgba(188,227,79,0.1)',
      color: '#BCE34F',
      border: 'rgba(188,227,79,0.25)',
    },
  }
  const s = styles[plan]
  return (
    <span
      className="rounded-full px-2 py-[2px] text-[10px] font-bold uppercase tracking-wider"
      style={{ background: s.bg, color: s.color, border: `1px solid ${s.border}` }}
    >
      {PLAN_LABEL[plan]}
    </span>
  )
}
```

- [ ] **Step 2: Verificar se todos os ícones importados existem no @phosphor-icons/react**

```bash
node -e "const p = require('./node_modules/@phosphor-icons/react'); ['MapPin','WhatsappLogo','Sparkle','CalendarBlank','EnvelopeSimple','UsersThree','Headset','ShieldCheck','ChartBar','ArrowRight','X','CheckCircle','Warning'].forEach(n => console.log(n, !!p[n]))"
```

Expected: todos `true`. Se algum for `false`, substituir pelo ícone equivalente.

- [ ] **Step 3: Verificar build TypeScript**

```bash
npx tsc --noEmit 2>&1 | head -20
```

Expected: zero erros em `PlanChangeNotification.tsx`.

- [ ] **Step 4: Commit**

```bash
git add src/components/PlanChangeNotification.tsx
git commit -m "feat: componente PlanChangeNotification — modal upgrade / card downgrade"
```

---

## Task 3 — Montar PlanChangeNotification em main.tsx

**Files:**
- Modify: `src/main.tsx`

- [ ] **Step 1: Adicionar import**

No arquivo `src/main.tsx`, localizar as linhas de import e adicionar após o import do `OrgProvider`:

```typescript
import { PlanChangeNotification } from '@/components/PlanChangeNotification'
```

- [ ] **Step 2: Montar o componente**

Localizar o bloco:
```tsx
<OrgProvider>
  <App />
  <Toaster ... />
</OrgProvider>
```

E substituir por:
```tsx
<OrgProvider>
  <App />
  <PlanChangeNotification />
  <Toaster
    position="bottom-right"
    toastOptions={{
      style: {
        fontFamily: 'Montserrat, sans-serif',
      },
    }}
  />
</OrgProvider>
```

- [ ] **Step 3: Verificar build completo**

```bash
npx tsc --noEmit 2>&1
```

Expected: zero erros.

- [ ] **Step 4: Rodar o dev server e testar manualmente**

```bash
npm run dev
```

Para simular a notificação durante desenvolvimento, abrir o console do browser e executar:

```javascript
// Simula evento Realtime de upgrade (Inicial → Pro)
// Acessar o contexto via window (só funciona se exposto para debug)
// Alternativa: no OrgContext, chamar setPlanChangeEvent diretamente via DevTools
```

O caminho mais prático para testar: usar Supabase Studio ou o painel de admin para alterar manualmente o campo `plan` de uma organização de teste. O Realtime vai disparar e o modal vai aparecer.

- [ ] **Step 5: Confirmar que o modal NÃO aparece no reload da página**

Recarregar a página após o `plan` já ter sido alterado → a notificação NÃO deve aparecer (prevPlanRef é inicializado com o plano atual no load, sem disparo).

- [ ] **Step 6: Confirmar que o modal aparece ao alterar plano via Realtime**

No Supabase Studio: `UPDATE organizations SET plan = 'pro' WHERE id = '<org_id>'` → em ≤2s o modal de upgrade deve aparecer no browser logado nessa org.

- [ ] **Step 7: Confirmar o card de downgrade**

No Supabase Studio: `UPDATE organizations SET plan = 'inicial' WHERE id = '<org_id>'` → card flutuante no canto inferior-direito deve aparecer.

- [ ] **Step 8: Commit final**

```bash
git add src/main.tsx
git commit -m "feat: montar PlanChangeNotification no app — notificação de troca de plano ativa"
```

---

## Self-Review

### Spec coverage
- ✅ Upgrade modal com overlay, gradient bar, feature list, botão primário
- ✅ Downgrade card flutuante canto inferior-direito, amber bar, features perdidas, upsell
- ✅ Tokens exatos do DizPara: `hsl(240,87%,9%)` card, `#0A0A93→#09C0E0→#BCE34F` gradient, `linear-gradient(135deg,#0A0A93,#008BFE)` botão
- ✅ Auto-dismiss upgrade 18s, downgrade sem auto-dismiss
- ✅ Não dispara no reload da página (prevPlanRef inicializado no load)
- ✅ Dispara apenas via Realtime (evento de banco real)
- ✅ Portal: renderiza acima de tudo via `createPortal(…, document.body)`
- ✅ Badge de transição com chip from → to

### Placeholder scan
- Nenhum TBD, TODO ou placeholder encontrado

### Type consistency
- `Plan` importado de `@/types/database` em ambos `OrgContext.tsx` e `PlanChangeNotification.tsx`
- `planChangeEvent: { from: Plan; to: Plan } | null` — tipo idêntico nos dois arquivos
- `dismissPlanChangeEvent: () => void` — assinatura idêntica na interface e na implementação
