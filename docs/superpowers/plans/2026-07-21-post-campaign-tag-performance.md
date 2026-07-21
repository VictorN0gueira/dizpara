# Resumo Pós-Campanha — Fase 6: Segmentação por Tag — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mostrar, numa campanha, como cada tag de lead performou (taxa de entrega e taxa de engajamento) — 100% client-side, sem nenhuma query nova além de estender uma já existente para incluir `tags`.

**Architecture:** Uma função pura testável `src/lib/tagPerformance.ts` (mesma convenção de `campaignHealthGrade.ts`/`campaignInsights.ts`/`replyCurve.ts`) agrupa os `recipients` já carregados por `leads.tags`. Um novo bloco JSX em `src/pages/CampaignDetail.tsx`, estilo idêntico ao callout de "Falhas por tipo de erro" já existente, renderiza o resultado — só aparece se pelo menos um destinatário tiver tags.

**Tech Stack:** React, TypeScript, Vitest.

## Global Constraints

- **Nenhuma query nova.** A query de `campaign_recipients` já existente (`queryKey: ['campaign-recipients', id]`) só precisa estender o `select` pra incluir `leads.tags` — não criar uma segunda query.
- **Renderização condicional**: o bloco "Desempenho por tag" só aparece se existir pelo menos 1 destinatário com `leads.tags` não-vazio (`tags != null && tags.length > 0`). Campanhas sem nenhum lead tageado não devem mostrar um bloco vazio.
- **Definição de "engajamento" por canal**: WhatsApp usa `replied_at != null`; e-mail usa `status === 'abriu' || status === 'clicou'` (já são os status usados em `recipientStatusConfig` no mesmo arquivo). Um destinatário só entra no denominador de "taxa de entrega" (`total`) e no numerador de entregues (`status !== 'falhou' && status !== 'pendente' && status !== 'processando'`).
- **Nunca disparar campanha real para leads reais para testar** — usar dados de teste no org `1ebf2337-4e4e-4180-839b-3da2a7218f77` via SSH/psql, removidos ao final (Task 4).

---

### Task 1: Estender query + tipo de destinatário com `tags`

**Files:**
- Modify: `src/pages/CampaignDetail.tsx`

**Interfaces:**
- Produces: `RecipientWithLead.leads` passa a incluir `tags: string[] | null`. Consumido pela Task 3.

- [ ] **Step 1: Estender a interface `RecipientWithLead`**

Encontre (perto do topo do arquivo):

```typescript
interface RecipientWithLead extends DbCampaignRecipient {
  leads: { name: string; email: string | null; phone: string | null } | null
}
```

Troque por:

```typescript
interface RecipientWithLead extends DbCampaignRecipient {
  leads: { name: string; email: string | null; phone: string | null; tags: string[] | null } | null
}
```

- [ ] **Step 2: Estender o `select` da query**

Encontre (dentro do `useQuery<RecipientWithLead[]>` de `campaign-recipients`):

```typescript
      const { data, error } = await supabase
        .from('campaign_recipients')
        .select('*, leads(name, email, phone)')
        .eq('campaign_id', id!)
        .order('created_at', { ascending: true })
        .limit(3000)
```

Troque a linha do `.select(...)` por:

```typescript
        .select('*, leads(name, email, phone, tags)')
```

**IMPORTANTE**: só essas duas mudanças pontuais neste arquivo nesta task. Não toque em mais nada.

- [ ] **Step 3: `npx tsc --noEmit`**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

- [ ] **Step 4: Commit**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "feat(campaign-summary): inclui tags do lead na query de destinatarios"
```

---

### Task 2: `src/lib/tagPerformance.ts` — função pura de desempenho por tag

**Files:**
- Create: `src/lib/tagPerformance.ts`
- Test: `src/lib/__tests__/tagPerformance.test.ts`

**Interfaces:**
- Produces: `TagPerformanceRow` (interface `{ tag: string; total: number; deliveryRate: number; engagementRate: number | null }`), `buildTagPerformance(recipients, channel): TagPerformanceRow[]`. Consumida pela Task 3.

- [ ] **Step 1: Escrever os testes (falhando)**

Crie `src/lib/__tests__/tagPerformance.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { buildTagPerformance } from '../tagPerformance'

describe('buildTagPerformance', () => {
  it('retorna vazio quando nenhum recipient tem tags', () => {
    const recipients = [
      { status: 'enviado' as const, replied_at: null, leads: { tags: null } },
      { status: 'enviado' as const, replied_at: null, leads: null },
    ]
    expect(buildTagPerformance(recipients, 'whatsapp')).toEqual([])
  })

  it('agrupa por tag e calcula taxa de entrega e engajamento (whatsapp usa replied_at)', () => {
    const recipients = [
      { status: 'enviado' as const, replied_at: '2026-01-01T00:00:00Z', leads: { tags: ['vip'] } },
      { status: 'enviado' as const, replied_at: null, leads: { tags: ['vip'] } },
      { status: 'falhou' as const, replied_at: null, leads: { tags: ['vip'] } },
    ]
    const result = buildTagPerformance(recipients, 'whatsapp')
    expect(result).toEqual([
      { tag: 'vip', total: 3, deliveryRate: 2 / 3, engagementRate: 1 / 2 },
    ])
  })

  it('email usa status abriu/clicou para engajamento, não replied_at', () => {
    const recipients = [
      { status: 'abriu' as const, replied_at: null, leads: { tags: ['newsletter'] } },
      { status: 'enviado' as const, replied_at: null, leads: { tags: ['newsletter'] } },
    ]
    const result = buildTagPerformance(recipients, 'email')
    expect(result).toEqual([
      { tag: 'newsletter', total: 2, deliveryRate: 1, engagementRate: 0.5 },
    ])
  })

  it('um recipient com múltiplas tags conta para cada tag separadamente', () => {
    const recipients = [
      { status: 'enviado' as const, replied_at: null, leads: { tags: ['a', 'b'] } },
    ]
    const result = buildTagPerformance(recipients, 'whatsapp')
    expect(result).toEqual([
      { tag: 'a', total: 1, deliveryRate: 1, engagementRate: 0 },
      { tag: 'b', total: 1, deliveryRate: 1, engagementRate: 0 },
    ])
  })

  it('engagementRate é null quando não há nenhum destinatário entregue para a tag (evita divisão por zero)', () => {
    const recipients = [
      { status: 'falhou' as const, replied_at: null, leads: { tags: ['sozinho'] } },
    ]
    const result = buildTagPerformance(recipients, 'whatsapp')
    expect(result).toEqual([
      { tag: 'sozinho', total: 1, deliveryRate: 0, engagementRate: null },
    ])
  })

  it('resultado é ordenado por total de destinatários, decrescente', () => {
    const recipients = [
      { status: 'enviado' as const, replied_at: null, leads: { tags: ['pequena'] } },
      { status: 'enviado' as const, replied_at: null, leads: { tags: ['grande'] } },
      { status: 'enviado' as const, replied_at: null, leads: { tags: ['grande'] } },
    ]
    const result = buildTagPerformance(recipients, 'whatsapp')
    expect(result.map(r => r.tag)).toEqual(['grande', 'pequena'])
  })
})
```

- [ ] **Step 2: Rodar os testes e confirmar que falham**

Run: `npx vitest run src/lib/__tests__/tagPerformance.test.ts`
Expected: FAIL — `Cannot find module '../tagPerformance'`.

- [ ] **Step 3: Implementar `src/lib/tagPerformance.ts`**

```typescript
import type { RecipientStatus, CampaignChannel } from '@/types/database'

export interface TagPerformanceRow {
  tag: string
  total: number
  deliveryRate: number
  engagementRate: number | null
}

interface RecipientForTagPerformance {
  status: RecipientStatus
  replied_at: string | null
  leads: { tags: string[] | null } | null
}

const NOT_DELIVERED_STATUSES = new Set<RecipientStatus>(['falhou', 'pendente', 'processando'])

function isEngaged(r: RecipientForTagPerformance, channel: CampaignChannel): boolean {
  if (channel === 'whatsapp') return !!r.replied_at
  return r.status === 'abriu' || r.status === 'clicou'
}

/**
 * Agrupa recipients por tag do lead e calcula taxa de entrega e taxa de
 * engajamento por tag. Um recipient com múltiplas tags conta para cada tag
 * separadamente (mesmo destinatário pode aparecer em mais de uma linha).
 * engagementRate é null quando não há nenhum destinatário entregue pra
 * aquela tag (evita divisão por zero).
 */
export function buildTagPerformance(
  recipients: RecipientForTagPerformance[],
  channel: CampaignChannel,
): TagPerformanceRow[] {
  const byTag = new Map<string, { total: number; delivered: number; engaged: number }>()

  for (const r of recipients) {
    const tags = r.leads?.tags
    if (!tags || tags.length === 0) continue

    const delivered = !NOT_DELIVERED_STATUSES.has(r.status)
    const engaged = delivered && isEngaged(r, channel)

    for (const tag of tags) {
      const entry = byTag.get(tag) ?? { total: 0, delivered: 0, engaged: 0 }
      entry.total += 1
      if (delivered) entry.delivered += 1
      if (engaged) entry.engaged += 1
      byTag.set(tag, entry)
    }
  }

  return Array.from(byTag.entries())
    .map(([tag, { total, delivered, engaged }]) => ({
      tag,
      total,
      deliveryRate: total > 0 ? delivered / total : 0,
      engagementRate: delivered > 0 ? engaged / delivered : null,
    }))
    .sort((a, b) => b.total - a.total)
}
```

- [ ] **Step 4: Rodar os testes e confirmar que passam**

Run: `npx vitest run src/lib/__tests__/tagPerformance.test.ts`
Expected: PASS — 6/6 testes.

- [ ] **Step 5: `npx tsc --noEmit`**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

- [ ] **Step 6: Commit**

```bash
git add src/lib/tagPerformance.ts src/lib/__tests__/tagPerformance.test.ts
git commit -m "feat(campaign-summary): funcao pura buildTagPerformance"
```

---

### Task 3: Bloco "Desempenho por tag" em `CampaignDetail.tsx`

**Files:**
- Modify: `src/pages/CampaignDetail.tsx`

**Interfaces:**
- Consumes: `buildTagPerformance` (Task 2), `recipients`/`campaign.channel` (já existentes).

- [ ] **Step 1: Importar e calcular os dados**

Junto ao import já existente de `import { buildReplyCurveData, computeAvgReplyTimeHours } from '@/lib/replyCurve'`, adicione:

```typescript
import { buildTagPerformance } from '@/lib/tagPerformance'
```

Junto às outras variáveis de dado já calculadas com `useMemo` (`replyCurveData`, `avgReplyTimeHours`), adicione:

```typescript
  const tagPerformance = useMemo(
    () => buildTagPerformance(recipients ?? [], campaign?.channel ?? 'whatsapp'),
    [recipients, campaign?.channel]
  )
```

- [ ] **Step 2: Renderizar o bloco**

Encontre o callout "Failed errors callout" já existente (procure `{failedCount > 0 && (` — é o bloco de "Falhas por tipo de erro", com o comentário `{/* Failed errors callout — agrupado por motivo */}`). Adicione IMEDIATAMENTE DEPOIS do fechamento desse bloco (depois do `)}` dele, antes do comentário `{/* Recipients table */}`):

```typescript
      {tagPerformance.length > 0 && (
        <div className="rounded-xl border bg-card overflow-hidden">
          <div className="flex items-start gap-3 p-4 border-b">
            <Tag size={18} className="text-brand-blue flex-shrink-0 mt-0.5" weight="fill" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium">Desempenho por tag</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Taxa de entrega e engajamento dos destinatários, agrupados pela tag do lead.
              </p>
            </div>
          </div>
          <div className="divide-y">
            {tagPerformance.map(row => (
              <div key={row.tag} className="flex items-center gap-3 px-4 py-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold">{row.tag}</span>
                    <span className="text-[11px] font-bold px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground">
                      {row.total}×
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {Math.round(row.deliveryRate * 100)}% entregues
                    {row.engagementRate !== null && (
                      <> · {Math.round(row.engagementRate * 100)}% {campaign?.channel === 'whatsapp' ? 'responderam' : 'abriram/clicaram'}</>
                    )}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
```

3a. Adicione `Tag` ao bloco de import do `@phosphor-icons/react` já existente (junto aos outros ícones, ex.: depois de `CaretUp,` da Fase 5 — NÃO crie um segundo `import`).

**IMPORTANTE**: só essas inserções pontuais (import da lib, variável `tagPerformance`, import do ícone `Tag`, bloco JSX). Não altere mais nada.

- [ ] **Step 3: `npx tsc --noEmit && npm run build`**

Run: `npx tsc --noEmit && npm run build`
Expected: ambos limpos.

- [ ] **Step 4: Commit**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "feat(campaign-summary): bloco de desempenho por tag na campanha"
```

---

### Task 4: Revisão + deploy + verificação funcional

**Files:**
- Nenhum arquivo novo.

- [ ] **Step 1: Dispatch de revisor react-reviewer (sonnet)**

Confirmar: (a) nenhuma query nova (só extensão do `select` já existente); (b) `tagPerformance` usa `useMemo` corretamente; (c) o bloco só renderiza quando há tags; (d) nenhuma regressão no restante do arquivo.

- [ ] **Step 2: Confirmar com o usuário antes de aplicar no frontend de produção**

Deploy real do frontend (`git push` + deploy do `dizpara-front` via API tRPC do Easypanel).

- [ ] **Step 3: Verificação funcional real via Playwright**

Usar dados de teste no org `1ebf2337-4e4e-4180-839b-3da2a7218f77`: criar uma campanha concluída com destinatários ligados a leads com tags variadas (ex.: 2 leads com tag "vip", 1 com tag "novo", 1 sem tag) e status/replied_at variados, pra exercitar o cálculo de taxa de entrega/engajamento por tag. Confirmar que o bloco "Desempenho por tag" aparece com os números certos e nenhum erro de console. Login via credenciais em `Acessos/DizPara.md` se a sessão do browser tiver expirado. Remover os dados de teste ao final.

- [ ] **Step 4: Registrar no ledger**

```
## Resumo Pós-Campanha — Fase 6 (Segmentação por tag)
Task 1: complete (commit <hash>) - query de destinatarios inclui leads.tags
Task 2: complete (commit <hash>) - buildTagPerformance (funcao pura, TDD, 6 testes)
Task 3: complete (commit <hash>) - bloco "Desempenho por tag" em CampaignDetail
Task 4: complete - deploy real, verificado via Playwright com dados de teste
FASE 6: 4/4 tasks completas.
```

## Self-Review

**Cobertura:** extensão de query+tipo (Task 1), cálculo por tag (Task 2), UI (Task 3) cobrem o item 8 do plano mestre ("Segmentação por tag do lead").

**Placeholders:** nenhum — os 6 testes da Task 2 e o JSX completo da Task 3 estão escritos por extenso.

**Consistência de tipos:** `TagPerformanceRow` (Task 2) é usado sem redefinição na Task 3 (só consumido via `.map`). `RecipientForTagPerformance` (Task 2) é estruturalmente compatível com `RecipientWithLead` (Task 1) — ambos têm `status`, `replied_at`, `leads.tags` com os mesmos tipos, então `recipients ?? []` (tipado como `RecipientWithLead[]`) satisfaz `RecipientForTagPerformance[]` por compatibilidade estrutural, sem cast.
