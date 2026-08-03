# Redesenho do PlanChangeNotification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesenhar `PlanChangeNotification.tsx` (upgrade modal + downgrade card) pra suportar tema claro/escuro de verdade e mostrar a diferença real de recursos entre o par de planos (from→to) em vez de listas estáticas por plano isolado.

**Architecture:** Nova função `diffPlanFeatures(from, to)` em `src/lib/planFeatures.ts` compara linha a linha o `PLAN_FEATURE_MATRIX` já existente e retorna só o que mudou. Um novo sub-componente `FeatureDiffList` (compartilhado entre upgrade e downgrade) renderiza os 5 primeiros itens + "ver mais" expansível. Todo estilo inline HSL/hex fixo vira classes Tailwind com variantes `dark:`.

**Tech Stack:** React/TypeScript, Tailwind CSS, Vitest, Phosphor Icons.

---

### Task 1: `diffPlanFeatures` em `src/lib/planFeatures.ts` (TDD)

**Files:**
- Modify: `src/lib/planFeatures.ts`
- Test: `src/lib/__tests__/planFeatures.test.ts` (novo arquivo)

O arquivo atual (`src/lib/planFeatures.ts`, 55 linhas) exporta `PlanFeatureValue`, `PlanFeatureRow` e `PLAN_FEATURE_MATRIX`. Vamos adicionar a função de diff nele, já que ela opera diretamente sobre essa matriz.

- [ ] **Step 1: Escrever os testes que falham primeiro**

Criar `src/lib/__tests__/planFeatures.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { diffPlanFeatures } from '../planFeatures'

describe('diffPlanFeatures', () => {
  it('retorna array vazio quando from e to são o mesmo plano', () => {
    expect(diffPlanFeatures('pro', 'pro')).toEqual([])
  })

  it('detecta diferença textual em par adjacente (inicial -> pro)', () => {
    const diffs = diffPlanFeatures('inicial', 'pro')
    const fluxos = diffs.find(d => d.label === 'Fluxos PLUS (automações visuais)')
    expect(fluxos).toEqual({ label: 'Fluxos PLUS (automações visuais)', from: '5', to: '10' })
  })

  it('detecta diferença booleana (basico -> inicial ganha Smart Lists)', () => {
    const diffs = diffPlanFeatures('basico', 'inicial')
    const smartLists = diffs.find(d => d.label === 'Smart Lists (segmentos)')
    expect(smartLists).toEqual({ label: 'Smart Lists (segmentos)', from: false, to: true })
  })

  it('não inclui linhas idênticas entre os planos (ex: Campanhas de e-mail, sempre Ilimitadas)', () => {
    const diffs = diffPlanFeatures('basico', 'business')
    const emailCampaigns = diffs.find(d => d.label === 'Campanhas de e-mail')
    expect(emailCampaigns).toBeUndefined()
  })

  it('detecta TODAS as diferenças ao pular vários tiers (business -> basico = 18 linhas mudam)', () => {
    const diffs = diffPlanFeatures('business', 'basico')
    expect(diffs).toHaveLength(18)
  })

  it('preserva a ordem original da PLAN_FEATURE_MATRIX (não reordena por relevância)', () => {
    const diffs = diffPlanFeatures('business', 'basico')
    expect(diffs[0].label).toBe('Leads capturados/mês via Google Maps')
  })
})
```

- [ ] **Step 2: Rodar os testes e confirmar que falham**

Run: `npx vitest run src/lib/__tests__/planFeatures.test.ts`
Expected: FAIL — `diffPlanFeatures` não existe ainda em `../planFeatures`.

- [ ] **Step 3: Implementar `diffPlanFeatures`**

Em `src/lib/planFeatures.ts`, adicionar ao final do arquivo (depois de `PLAN_FEATURE_MATRIX`):

```ts
export interface PlanFeatureDiff {
  label: string
  from: PlanFeatureValue
  to: PlanFeatureValue
}

/**
 * Compara duas colunas da PLAN_FEATURE_MATRIX e retorna só as linhas onde
 * o valor muda entre os dois planos — funciona pra qualquer par, incluindo
 * pulando tiers (ex.: business -> basico pula inicial e pro).
 */
export function diffPlanFeatures(from: Plan, to: Plan): PlanFeatureDiff[] {
  return PLAN_FEATURE_MATRIX
    .filter(row => row[from] !== row[to])
    .map(row => ({ label: row.label, from: row[from], to: row[to] }))
}
```

E no topo do arquivo, adicionar o import do tipo `Plan` (o arquivo hoje não importa nada):

```ts
import type { Plan } from '@/types/database'
```

- [ ] **Step 4: Rodar os testes de novo e confirmar que passam**

Run: `npx vitest run src/lib/__tests__/planFeatures.test.ts`
Expected: PASS — todos os 6 testes.

- [ ] **Step 5: Commit**

```bash
git add src/lib/planFeatures.ts src/lib/__tests__/planFeatures.test.ts
git commit -m "feat(billing): adiciona diffPlanFeatures pra comparar planos de verdade"
```

---

### Task 2: Reescrever `PlanChangeNotification.tsx` — tema claro/escuro + lista real de diferenças

**Files:**
- Modify: `src/components/PlanChangeNotification.tsx` (reescrita quase completa — arquivo inteiro substituído abaixo)

O arquivo atual tem 386 linhas: imports de ícones (vários só usados pelos arrays estáticos que serão removidos), `PLAN_ORDER`/`PLAN_LABEL`, os arrays `UPGRADE_FEATURES`/`DOWNGRADE_LOST` (linhas 32-94, REMOVIDOS), o componente raiz `PlanChangeNotification`, `UpgradeModal`, `DowngradeCard`, e `PlanChip`.

**Mudanças deliberadas de comportamento (documentadas aqui pra não surpreender no code review):**
- O `UpgradeModal` hoje mostra um ícone colorido por feature (ex.: `WhatsappLogo`, `Sparkle`) e um badge "Novo" no primeiro item. A `PLAN_FEATURE_MATRIX` só tem `label` (sem ícone por linha) — a nova lista usa um ícone único e consistente (check verde pra ganho, `X` vermelho pra perda) em vez do ícone específico por feature, e não tem mais o badge "Novo". Isso é uma simplificação deliberada pra poder reaproveitar a mesma matriz de dados nos dois lados (upgrade e downgrade) sem manter um segundo mapeamento label→ícone.
- O texto do cabeçalho do `DowngradeCard` passa a ser dinâmico ("N recursos foram reduzidos ou desativados") em vez do texto fixo "Alguns recursos foram desativados".

- [ ] **Step 1: Substituir o conteúdo inteiro do arquivo**

Substituir TODO o conteúdo de `src/components/PlanChangeNotification.tsx` por:

```tsx
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowRight,
  X,
  CheckCircle,
  Warning,
} from '@phosphor-icons/react'
import { useOrg } from '@/contexts/OrgContext'
import type { Plan } from '@/types/database'
import { diffPlanFeatures, type PlanFeatureDiff } from '@/lib/planFeatures'

// ─── Ordem dos planos ─────────────────────────────────────────────────────────
const PLAN_ORDER: Record<Plan, number> = { basico: -1, inicial: 0, pro: 1, business: 2 }
const PLAN_LABEL: Record<Plan, string> = {
  basico: 'Básico',
  inicial: 'Starter',
  pro: 'Pro',
  business: 'Business',
}

// ─── Componente raiz ──────────────────────────────────────────────────────────
export function PlanChangeNotification() {
  const { planChangeEvent, dismissPlanChangeEvent } = useOrg()
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const isUpgrade = planChangeEvent
    ? PLAN_ORDER[planChangeEvent.to] > PLAN_ORDER[planChangeEvent.from]
    : false

  // Auto-dismiss upgrade após 18 s — downgrade nunca auto-dispensa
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
      ? <UpgradeModal  event={planChangeEvent} onDismiss={dismissPlanChangeEvent} />
      : <DowngradeCard event={planChangeEvent} onDismiss={dismissPlanChangeEvent} />,
    document.body,
  )
}

// ─── Lista de diferenças (compartilhada entre upgrade e downgrade) ───────────
// Achado do brainstorming (2026-08-03): Business→Básico pula 2 tiers e muda
// 18 linhas da matriz de uma vez — não cabe tudo num card compacto sem
// estourar a tela. Mostra os 5 primeiros itens (ordem natural da matriz,
// já priorizada por relevância) + "ver mais" expande o resto com scroll
// interno.
function FeatureDiffList({ diffs, tone }: { diffs: PlanFeatureDiff[]; tone: 'gain' | 'loss' }) {
  const [expanded, setExpanded] = useState(false)
  const visible = expanded ? diffs : diffs.slice(0, 5)
  const remaining = diffs.length - 5

  return (
    <div>
      <div className={expanded ? 'max-h-[220px] space-y-2 overflow-y-auto pr-1' : 'space-y-2'}>
        {visible.map((d) => (
          <div
            key={d.label}
            data-testid="plan-feature-diff-item"
            className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400"
          >
            {tone === 'loss' ? (
              <X size={11} weight="bold" className="flex-shrink-0 text-red-500 dark:text-red-400/80" />
            ) : (
              <CheckCircle size={11} weight="fill" className="flex-shrink-0 text-emerald-500 dark:text-emerald-400" />
            )}
            <span className="flex-1">{d.label}</span>
            {typeof d.from === 'string' && typeof d.to === 'string' && (
              <span className="flex-shrink-0 text-[11px] text-zinc-400 dark:text-zinc-500">
                {d.from} &rarr; {d.to}
              </span>
            )}
          </div>
        ))}
      </div>
      {remaining > 0 && (
        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
          className="mt-2 text-[11.5px] font-semibold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400 dark:hover:text-indigo-300"
        >
          {expanded ? 'Mostrar menos' : `+ ${remaining} recurso${remaining > 1 ? 's' : ''} adicion${remaining > 1 ? 'ais' : 'al'}`}
        </button>
      )}
    </div>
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
  const gains = diffPlanFeatures(event.from, event.to)

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget) onDismiss() }}
    >
      <div
        data-testid="plan-change-upgrade-modal"
        className="relative w-full max-w-md overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Gradiente topo */}
        <div className="h-[3px] w-full bg-gradient-to-r from-[#0A0A93] via-[#008BFE] to-[#09C0E0]" />

        {/* Header */}
        <div className="flex flex-col items-center px-6 pt-6 pb-4 text-center">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-zinc-200 bg-zinc-50 px-3 py-[5px] dark:border-zinc-700 dark:bg-zinc-800">
            <PlanChip plan={event.from} />
            <ArrowRight size={12} className="text-muted-foreground" />
            <PlanChip plan={event.to} />
          </div>

          <CheckCircle size={36} weight="fill" className="mb-2 text-[#09C0E0]" />
          <h2 className="text-lg font-semibold leading-tight text-zinc-900 dark:text-zinc-50">
            Bem-vindo ao plano {PLAN_LABEL[event.to]}!
          </h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Seu plano foi atualizado. Os limites e recursos abaixo já estão liberados (mensagens interativas de WhatsApp continuam sujeitas aos 10 dias de aquecimento do número, se aplicável).
          </p>
        </div>

        {/* Lista de features */}
        {gains.length > 0 && (
          <div className="px-6 pb-2">
            <p className="mb-3 text-[10px] font-semibold uppercase tracking-widest text-zinc-400 dark:text-zinc-500">
              O que você ganhou
            </p>
            <FeatureDiffList diffs={gains} tone="gain" />
          </div>
        )}

        {/* Footer */}
        <div className="flex flex-col gap-2 px-6 py-5">
          <button
            onClick={onDismiss}
            className="w-full rounded-xl bg-gradient-to-br from-[#0A0A93] to-[#008BFE] py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 active:opacity-80"
          >
            Explorar recursos
          </button>
          <button
            onClick={onDismiss}
            className="w-full rounded-xl py-2 text-sm font-medium text-zinc-500 transition-colors hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-50"
          >
            Fechar
          </button>
        </div>

        {/* Botão X */}
        <button
          onClick={onDismiss}
          className="absolute right-3 top-4 flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-50"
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
  const losses = diffPlanFeatures(event.from, event.to)

  return (
    <div
      data-testid="plan-change-downgrade-card"
      className="fixed bottom-5 right-5 z-[9999] w-80 overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
    >
      {/* Barra âmbar topo */}
      <div className="h-[3px] w-full bg-gradient-to-r from-amber-700 via-amber-600 to-amber-400" />

      <div className="p-5">
        {/* Header */}
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400">
              <Warning size={16} weight="fill" />
            </span>
            <div>
              <div className="mb-1 flex items-center gap-1.5">
                <PlanChip plan={event.from} />
                <ArrowRight size={10} className="text-muted-foreground" />
                <PlanChip plan={event.to} />
              </div>
              <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Plano alterado</p>
              <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                {losses.length} recurso{losses.length !== 1 ? 's' : ''} {losses.length !== 1 ? 'foram' : 'foi'} reduzido{losses.length !== 1 ? 's' : ''} ou desativado{losses.length !== 1 ? 's' : ''}
              </p>
            </div>
          </div>
          <button
            onClick={onDismiss}
            className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-50"
            aria-label="Fechar"
          >
            <X size={12} />
          </button>
        </div>

        {/* Diferenças */}
        {losses.length > 0 && (
          <div className="mb-4">
            <p className="mb-2 text-[10px] font-semibold uppercase tracking-widest text-zinc-400 dark:text-zinc-500">
              O que mudou
            </p>
            <FeatureDiffList diffs={losses} tone="loss" />
          </div>
        )}

        {/* Ações */}
        <div className="flex gap-2">
          <a
            href="/billing"
            className="flex-1 rounded-xl bg-gradient-to-br from-[#0A0A93] to-[#008BFE] py-2 text-center text-xs font-semibold text-white transition-opacity hover:opacity-90"
          >
            Reativar {PLAN_LABEL[event.from]}
          </a>
          <button
            onClick={onDismiss}
            className="flex-1 rounded-xl border border-zinc-200 py-2 text-xs font-medium text-zinc-500 transition-colors hover:text-zinc-900 dark:border-zinc-700 dark:text-zinc-400 dark:hover:text-zinc-50"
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
  const styles: Record<Plan, string> = {
    basico: 'border-zinc-200 bg-zinc-100 text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400',
    inicial: 'border-zinc-200 bg-zinc-100 text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400',
    pro: 'border-cyan-200 bg-cyan-50 text-cyan-600 dark:border-cyan-900 dark:bg-cyan-950/30 dark:text-cyan-400',
    business: 'border-lime-200 bg-lime-50 text-lime-700 dark:border-lime-900 dark:bg-lime-950/30 dark:text-lime-400',
  }
  return (
    <span className={`rounded-full border px-2 py-[2px] text-[10px] font-bold uppercase tracking-wider ${styles[plan]}`}>
      {PLAN_LABEL[plan]}
    </span>
  )
}
```

- [ ] **Step 2: Rodar o build local pra confirmar que compila**

Run: `pnpm build`
Expected: build limpo, sem erros de tipo (mesmo comando do deploy do Easypanel).

- [ ] **Step 3: Commit**

```bash
git add src/components/PlanChangeNotification.tsx
git commit -m "feat(billing): redesenha PlanChangeNotification com tema claro/escuro e diff real de planos"
```

---

### Task 3: Verificação ao vivo (manual — não dá pra testar visual automaticamente)

**Files:** nenhum arquivo novo — só verificação no navegador.

- [ ] **Step 1: Rodar o app localmente**

Run: `pnpm dev`

- [ ] **Step 2: Forçar os 4 cenários visualmente**

Como `planChangeEvent` vem de `useOrg()` (populado por uma mudança real de plano, normalmente via webhook do Stripe), pra testar sem esperar um evento real: abrir o DevTools do navegador na página do app já logado e rodar no console (ou usar o método que o app já expõe pra simular, se houver — checar `OrgContext.tsx` por uma função de teste/dev antes de recorrer a isso). Confirmar visualmente os 4 casos:

1. Upgrade de tier adjacente (ex.: `inicial` → `pro`) em tema **claro**.
2. Upgrade de tier adjacente em tema **escuro** (alternar o tema pelo toggle do app).
3. Downgrade pulando tiers (ex.: `business` → `basico`) em tema **claro** — confirmar que aparecem 18 itens, os 5 primeiros visíveis, "+ 13 recursos adicionais" clicável, expande com scroll, "Mostrar menos" recolhe.
4. Downgrade pulando tiers em tema **escuro** — mesma verificação.

- [ ] **Step 3: Confirmar que os itens numéricos e booleanos renderizam corretamente**

No card expandido do cenário 3, conferir visualmente:
- Itens com número mostram "label · valor_antigo → valor_novo" (ex.: "Fluxos PLUS (automações visuais) · 25 → 1").
- Itens booleanos mostram só o label, sem seta nem números (ex.: "Onboarding dedicado").

- [ ] **Step 4: Confirmar que nenhum outro fluxo quebrou**

Abrir `/billing` e confirmar que a tabela de comparação de planos ali (que já usa `PLAN_FEATURE_MATRIX` antes desta mudança) continua idêntica — este trabalho não deveria ter afetado `Billing.tsx`/`Landing.tsx`, já que `PLAN_FEATURE_MATRIX` em si não foi modificada, só uma função nova foi adicionada ao mesmo arquivo.
