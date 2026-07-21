# Resumo Pós-Campanha — Fase 5: Accordion de Destinatário + Curva de Respostas + Badge de Retry — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar mais visibilidade por destinatário (accordion com retry/tentativas/resposta), mostrar quando os destinatários de WhatsApp responderam (gráfico de curva de respostas + tempo médio) e sinalizar retries na Timeline de Sequência — tudo 100% client-side, sem nenhuma query nova.

**Architecture:** Duas funções puras testáveis isoladamente em `src/lib/replyCurve.ts` (mesma convenção de `campaignHealthGrade.ts`/`campaignInsights.ts` da Fase 3) alimentam um novo componente de gráfico `ReplyCurveChart` em `src/components/charts/LazyCampaignCharts.tsx` (mesmo padrão dos 3 gráficos já existentes ali — presentational, recebe `data` já calculado). O accordion por destinatário e o badge de retry são edições pontuais inline em `src/pages/CampaignDetail.tsx`, seguindo o mesmo estilo já usado nos blocos vizinhos (lista de destinatários e Timeline de Sequência).

**Tech Stack:** React, TypeScript, Recharts (já usado no projeto), Vitest (test runner já configurado, convenção `src/lib/__tests__/<nome>.test.ts`).

## Global Constraints

- **Nenhuma query nova.** Toda a Fase 5 é derivada de dados já carregados na página: `recipients` (query `campaign-recipients` já existente) e `sequenceSteps` (já existente). Nenhum novo `useQuery`, nenhuma nova RPC, nenhuma nova coluna.
- **Curva de respostas e tempo médio de resposta só fazem sentido para WhatsApp** (usa `replied_at`, que só é preenchido pelo canal WhatsApp — email usa `open_count`/`click_count`). Gatear com a mesma constante `isEmail` já usada no restante do arquivo (`!isEmail` para WhatsApp).
- **Nunca disparar campanha real para leads reais para testar** — usar dados de teste no org `1ebf2337-4e4e-4180-839b-3da2a7218f77` via SSH/psql, removidos ao final (Task 5).
- **Seguir a formatação de data já usada no arquivo**: `new Date(x).toLocaleString('pt-BR')` para timestamps completos — é o padrão em todo `CampaignDetail.tsx` (ex: linha 1706 `Enviado em {new Date(r.sent_at).toLocaleString('pt-BR')}`), não introduzir uma biblioteca de datas nova.

---

### Task 1: `src/lib/replyCurve.ts` — funções puras da curva de respostas

**Files:**
- Create: `src/lib/replyCurve.ts`
- Test: `src/lib/__tests__/replyCurve.test.ts`

**Interfaces:**
- Produces: `ReplyCurvePoint` (interface `{ hour: number; replies: number }`), `buildReplyCurveData(recipients, startedAt): ReplyCurvePoint[]`, `computeAvgReplyTimeHours(recipients): number | null`. Consumidas pela Task 2.

- [ ] **Step 1: Escrever os testes (falhando)**

Crie `src/lib/__tests__/replyCurve.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { buildReplyCurveData, computeAvgReplyTimeHours } from '../replyCurve'

describe('buildReplyCurveData', () => {
  it('retorna vazio quando startedAt é null', () => {
    expect(buildReplyCurveData([{ replied_at: '2026-01-01T12:00:00Z' }], null)).toEqual([])
  })

  it('retorna vazio quando nenhum recipient respondeu', () => {
    const startedAt = '2026-01-01T10:00:00Z'
    expect(buildReplyCurveData([{ replied_at: null }, { replied_at: null }], startedAt)).toEqual([])
  })

  it('agrupa respostas por hora relativa ao início, preenchendo horas vazias com 0', () => {
    const startedAt = '2026-01-01T10:00:00Z'
    const recipients = [
      { replied_at: '2026-01-01T10:15:00Z' }, // hora 0
      { replied_at: '2026-01-01T10:45:00Z' }, // hora 0
      { replied_at: '2026-01-01T12:10:00Z' }, // hora 2
    ]
    expect(buildReplyCurveData(recipients, startedAt)).toEqual([
      { hour: 0, replies: 2 },
      { hour: 1, replies: 0 },
      { hour: 2, replies: 1 },
    ])
  })

  it('ignora replied_at anterior ao início (dado inconsistente)', () => {
    const startedAt = '2026-01-01T10:00:00Z'
    const recipients = [{ replied_at: '2026-01-01T09:00:00Z' }]
    expect(buildReplyCurveData(recipients, startedAt)).toEqual([])
  })
})

describe('computeAvgReplyTimeHours', () => {
  it('retorna null quando nenhum recipient tem sent_at e replied_at preenchidos', () => {
    expect(computeAvgReplyTimeHours([{ sent_at: null, replied_at: null }])).toBeNull()
  })

  it('calcula a média em horas, arredondada em 1 casa decimal', () => {
    const recipients = [
      { sent_at: '2026-01-01T10:00:00Z', replied_at: '2026-01-01T11:00:00Z' }, // 1h
      { sent_at: '2026-01-01T10:00:00Z', replied_at: '2026-01-01T13:30:00Z' }, // 3.5h
    ]
    expect(computeAvgReplyTimeHours(recipients)).toBe(2.25)
  })

  it('ignora recipients sem replied_at ou sem sent_at', () => {
    const recipients = [
      { sent_at: '2026-01-01T10:00:00Z', replied_at: '2026-01-01T11:00:00Z' }, // 1h
      { sent_at: null, replied_at: '2026-01-01T11:00:00Z' },
      { sent_at: '2026-01-01T10:00:00Z', replied_at: null },
    ]
    expect(computeAvgReplyTimeHours(recipients)).toBe(1)
  })
})
```

- [ ] **Step 2: Rodar os testes e confirmar que falham**

Run: `npx vitest run src/lib/__tests__/replyCurve.test.ts`
Expected: FAIL — `Cannot find module '../replyCurve'`.

- [ ] **Step 3: Implementar `src/lib/replyCurve.ts`**

```typescript
export interface ReplyCurvePoint {
  hour: number
  replies: number
}

interface RepliedAtOnly {
  replied_at: string | null
}

interface SentAndRepliedAt {
  sent_at: string | null
  replied_at: string | null
}

/**
 * Agrupa respostas por hora relativa ao início da campanha (bucket=1h),
 * preenchendo horas sem resposta com 0 para que o gráfico não tenha buracos.
 * Ignora replied_at anterior a startedAt (dado inconsistente, nunca deveria
 * ocorrer em produção, mas evita gerar um gráfico com horas negativas).
 */
export function buildReplyCurveData(
  recipients: RepliedAtOnly[],
  startedAt: string | null,
): ReplyCurvePoint[] {
  if (!startedAt) return []
  const startMs = new Date(startedAt).getTime()
  if (Number.isNaN(startMs)) return []

  const buckets = new Map<number, number>()
  for (const r of recipients) {
    if (!r.replied_at) continue
    const repliedMs = new Date(r.replied_at).getTime()
    if (Number.isNaN(repliedMs) || repliedMs < startMs) continue
    const hour = Math.floor((repliedMs - startMs) / 3_600_000)
    buckets.set(hour, (buckets.get(hour) ?? 0) + 1)
  }

  if (buckets.size === 0) return []

  const maxHour = Math.max(...buckets.keys())
  const points: ReplyCurvePoint[] = []
  for (let h = 0; h <= maxHour; h++) {
    points.push({ hour: h, replies: buckets.get(h) ?? 0 })
  }
  return points
}

/** Tempo médio (em horas, 1 casa decimal) entre sent_at e replied_at, ignorando recipients sem os dois campos preenchidos. */
export function computeAvgReplyTimeHours(recipients: SentAndRepliedAt[]): number | null {
  const diffsHours: number[] = []
  for (const r of recipients) {
    if (!r.sent_at || !r.replied_at) continue
    const sentMs = new Date(r.sent_at).getTime()
    const repliedMs = new Date(r.replied_at).getTime()
    if (Number.isNaN(sentMs) || Number.isNaN(repliedMs) || repliedMs < sentMs) continue
    diffsHours.push((repliedMs - sentMs) / 3_600_000)
  }
  if (diffsHours.length === 0) return null
  const avg = diffsHours.reduce((a, b) => a + b, 0) / diffsHours.length
  return Math.round(avg * 10) / 10
}
```

- [ ] **Step 4: Rodar os testes e confirmar que passam**

Run: `npx vitest run src/lib/__tests__/replyCurve.test.ts`
Expected: PASS — 7/7 testes.

- [ ] **Step 5: `npx tsc --noEmit`**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

- [ ] **Step 6: Commit**

```bash
git add src/lib/replyCurve.ts src/lib/__tests__/replyCurve.test.ts
git commit -m "feat(campaign-summary): funcoes puras buildReplyCurveData e computeAvgReplyTimeHours"
```

---

### Task 2: `ReplyCurveChart` + integração em `CampaignDetail.tsx`

**Files:**
- Modify: `src/components/charts/LazyCampaignCharts.tsx`
- Modify: `src/pages/CampaignDetail.tsx`

**Interfaces:**
- Consumes: `buildReplyCurveData`, `computeAvgReplyTimeHours` (Task 1).
- Produces: componente `ReplyCurveChart({ data }: { data: { hour: number; replies: number }[] })`, exportado de `LazyCampaignCharts.tsx` no mesmo padrão de `BatchSentChart`/`EmailFunnelChart`/`ErrorBreakdownChart`.

- [ ] **Step 1: Adicionar `ReplyCurveChart` em `src/components/charts/LazyCampaignCharts.tsx`**

Abra o arquivo e adicione ao final (depois de `ErrorBreakdownChart`, linha 81), reaproveitando os imports de `recharts` já feitos no topo do arquivo (`AreaChart`, `Area`, `XAxis`, `YAxis`, `CartesianGrid`, `Tooltip`, `ResponsiveContainer` já importados na linha 6-9 — não duplique o import):

```typescript

interface ReplyCurveChartProps {
  data: { hour: number; replies: number }[]
}

export function ReplyCurveChart({ data }: ReplyCurveChartProps) {
  const chartData = data.map(p => ({ ...p, label: `${p.hour}h` }))
  return (
    <ResponsiveContainer width="100%" height={160}>
      <AreaChart data={chartData} margin={{ top: 5, right: 5, bottom: 0, left: -25 }}>
        <defs>
          <linearGradient id="gradReplies" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#06b6d4" stopOpacity={0.25} />
            <stop offset="95%" stopColor="#06b6d4" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
        <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} />
        <YAxis tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} allowDecimals={false} />
        <Tooltip contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 10, fontSize: 12 }} />
        <Area type="monotone" dataKey="replies" stroke="#06b6d4" strokeWidth={2} fill="url(#gradReplies)" name="Respostas" />
      </AreaChart>
    </ResponsiveContainer>
  )
}
```

- [ ] **Step 2: `npx tsc --noEmit`**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

- [ ] **Step 3: Commit do gráfico**

```bash
git add src/components/charts/LazyCampaignCharts.tsx
git commit -m "feat(campaign-summary): componente ReplyCurveChart"
```

- [ ] **Step 4: Integrar em `src/pages/CampaignDetail.tsx`**

4a. Junto aos outros lazy imports de gráfico (linha 47-49), adicione:

```typescript
const ReplyCurveChart = lazy(() => import('@/components/charts/LazyCampaignCharts').then(m => ({ default: m.ReplyCurveChart })))
```

4b. Junto ao import existente de `import { getWarmupState } from '@/lib/warmup'` (linha 42), adicione:

```typescript
import { buildReplyCurveData, computeAvgReplyTimeHours } from '@/lib/replyCurve'
```

4c. Junto às outras variáveis de dado de gráfico (`batchChartData`, `emailFunnelData`, `errorBreakdownChartData`, linhas 622-638), adicione:

```typescript
  const replyCurveData = !isEmail ? buildReplyCurveData(recipients ?? [], campaign?.started_at ?? null) : []
  const avgReplyTimeHours = !isEmail ? computeAvgReplyTimeHours(recipients ?? []) : null
```

4d. Depois do bloco do `ErrorBreakdownChart` (linhas 1426-1433, o último dos 3 gráficos existentes), adicione:

```typescript
      {!isEmail && replyCurveData.length > 0 && (
        <div className="bg-card border rounded-xl p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h3 className="text-sm font-semibold">Curva de respostas</h3>
            {avgReplyTimeHours !== null && (
              <span className="text-xs text-muted-foreground">
                Tempo médio até resposta: <strong className="text-foreground">{avgReplyTimeHours}h</strong>
              </span>
            )}
          </div>
          <Suspense fallback={<div className="h-[160px]" />}>
            <ReplyCurveChart data={replyCurveData} />
          </Suspense>
        </div>
      )}
```

**IMPORTANTE**: não altere mais nada nesses arquivos além dessas inserções pontuais (Step 1 em `LazyCampaignCharts.tsx`; Steps 4a-4d em `CampaignDetail.tsx`).

- [ ] **Step 5: `npx tsc --noEmit && npm run build`**

Run: `npx tsc --noEmit && npm run build`
Expected: ambos limpos.

- [ ] **Step 6: Commit da integração**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "feat(campaign-summary): integra ReplyCurveChart e tempo medio de resposta em CampaignDetail"
```

---

### Task 3: Accordion por destinatário

**Files:**
- Modify: `src/pages/CampaignDetail.tsx`

**Interfaces:**
- Consumes: campos já existentes em `RecipientWithLead` (que extends `DbCampaignRecipient`): `retry_count`, `attempted_at`, `claimed_at`, `retry_after`, `replied_at`.

- [ ] **Step 1: Adicionar estado de expansão**

Junto aos outros `useState` do topo do componente (linha 87-89, `filter`/`search`/`errorKindFilter`), adicione:

```typescript
  const [expandedRecipientId, setExpandedRecipientId] = useState<string | null>(null)
```

- [ ] **Step 2: Importar os ícones do toggle**

No bloco de imports do `@phosphor-icons/react` (linhas 4-33), adicione `CaretDown` e `CaretUp` à lista (mesmos ícones já usados em `CampaignTimeline.tsx`):

```typescript
  CaretDown,
  CaretUp,
```

(Adicione essas duas linhas dentro do bloco de import existente, por exemplo depois de `Trash,` na linha 32 — não crie um segundo `import` de `@phosphor-icons/react`.)

- [ ] **Step 3: Adicionar o botão de toggle e o painel expandido**

No map de destinatários (linhas 1678-1732), o `<div key={r.id} className="px-5 py-3">` de cada linha hoje só tem uma `<div className="flex items-start gap-3">` interna. Substitua o bloco completo do `.map` por:

```typescript
              {filteredRecipients.map(r => {
                const rs = recipientStatusConfig[r.status]
                const isExpanded = expandedRecipientId === r.id
                const hasDetails = r.retry_count > 0 || !!r.attempted_at || !!r.claimed_at || !!r.retry_after || !!r.replied_at
                return (
                  <div key={r.id} className="px-5 py-3">
                    <div className="flex items-start gap-3">
                      {/* Channel icon */}
                      <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${
                        isEmail ? 'bg-brand-blue/10' : 'bg-green-100 dark:bg-green-950/40'
                      }`}>
                        {isEmail
                          ? <EnvelopeSimple size={14} className="text-brand-blue" />
                          : <WhatsappLogo size={14} className="text-green-600" />
                        }
                      </div>

                      {/* Info */}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-medium truncate">{r.leads?.name ?? 'Lead desconhecido'}</p>
                          <span className={`flex items-center gap-1 text-xs ${rs.color}`}>
                            {rs.icon} {rs.label}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground truncate">
                          {isEmail ? (r.leads?.email ?? 'Sem email') : (r.leads?.phone ?? 'Sem telefone')}
                        </p>
                        {r.sent_at && (
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            Enviado em {new Date(r.sent_at).toLocaleString('pt-BR')}
                          </p>
                        )}
                        {r.status === 'falhou' && (
                          (() => {
                            const meta = getErrorMeta(r.error_kind as RecipientErrorKind)
                            const tone = TONE_CLASSES[meta.tone]
                            return (
                              <div className={`mt-1.5 px-2 py-1.5 rounded-md ${tone.bg} border ${tone.border} flex items-start gap-2`}>
                                <meta.Icon size={12} weight="fill" className={`${tone.text} flex-shrink-0 mt-0.5`} />
                                <div className="flex-1 min-w-0">
                                  <p className={`text-[11px] font-semibold ${tone.text}`}>{meta.label}</p>
                                  {r.error_msg && (
                                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                                      {r.error_msg}
                                    </p>
                                  )}
                                </div>
                              </div>
                            )
                          })()
                        )}
                      </div>

                      {/* Toggle de detalhes */}
                      <button
                        type="button"
                        onClick={() => setExpandedRecipientId(isExpanded ? null : r.id)}
                        aria-expanded={isExpanded}
                        aria-controls={`recipient-details-${r.id}`}
                        className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors flex-shrink-0 px-1.5 py-1 rounded-md hover:bg-muted"
                      >
                        Detalhes {isExpanded ? <CaretUp size={12} /> : <CaretDown size={12} />}
                      </button>
                    </div>

                    {isExpanded && (
                      <div id={`recipient-details-${r.id}`} className="mt-2 ml-11 rounded-lg bg-muted/40 border px-3 py-2 space-y-1">
                        {!hasDetails ? (
                          <p className="text-[11px] text-muted-foreground">Nenhum detalhe adicional para este destinatário.</p>
                        ) : (
                          <>
                            <p className="text-[11px] text-muted-foreground">
                              Tentativas: <strong className="text-foreground">{r.retry_count}</strong>
                            </p>
                            {r.claimed_at && (
                              <p className="text-[11px] text-muted-foreground">
                                Reservado para envio em: {new Date(r.claimed_at).toLocaleString('pt-BR')}
                              </p>
                            )}
                            {r.attempted_at && (
                              <p className="text-[11px] text-muted-foreground">
                                Última tentativa: {new Date(r.attempted_at).toLocaleString('pt-BR')}
                              </p>
                            )}
                            {r.retry_after && (
                              <p className="text-[11px] text-muted-foreground">
                                Próxima nova tentativa em: {new Date(r.retry_after).toLocaleString('pt-BR')}
                              </p>
                            )}
                            {r.replied_at && (
                              <p className="text-[11px] text-green-600 dark:text-green-400 font-medium">
                                Respondeu em: {new Date(r.replied_at).toLocaleString('pt-BR')}
                              </p>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
```

**IMPORTANTE**: esta Task só toca o `.map` de destinatários (linhas ~1678-1732) mais os dois pontos de import/estado dos Steps 1-2. Não altere o restante do arquivo.

- [ ] **Step 4: `npx tsc --noEmit`**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

- [ ] **Step 5: Commit**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "feat(campaign-summary): accordion de detalhes por destinatario (retries, timestamps, resposta)"
```

---

### Task 4: Badge de retry na Timeline de Sequência

**Files:**
- Modify: `src/pages/CampaignDetail.tsx`

**Interfaces:**
- Consumes: `seqStep.retry_count` (campo de `DbCampaignStep`, já alinhado na Fase 2).

- [ ] **Step 1: Adicionar o badge**

No bloco de badges de cada step da sequência (linhas 1357-1367), adicione um badge condicional junto ao badge de status já existente:

```typescript
                        <div className="flex items-center gap-2 flex-wrap">
                          {idx > 0 && (
                            <span className="text-[10px] text-muted-foreground bg-muted px-1.5 py-0.5 rounded-md">
                              {conditionLabels[seqStep.delay_condition] ?? seqStep.delay_condition}
                              {seqStep.delay_hours > 0 && ` · ${seqStep.delay_hours}h`}
                            </span>
                          )}
                          {seqStep.retry_count > 0 && (
                            <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-400 bg-amber-100 dark:bg-amber-950/40 px-1.5 py-0.5 rounded-md">
                              {seqStep.retry_count} tentativa{seqStep.retry_count !== 1 ? 's' : ''}
                            </span>
                          )}
                          <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-md ${sc.text}`}>
                            {statusLabels[seqStep.status] ?? seqStep.status}
                          </span>
                        </div>
```

**IMPORTANTE**: só adicione o novo `<span>` do badge de retry — não altere os outros dois `<span>` já existentes nesse bloco.

- [ ] **Step 2: `npx tsc --noEmit && npm run build`**

Run: `npx tsc --noEmit && npm run build`
Expected: ambos limpos.

- [ ] **Step 3: Commit**

```bash
git add src/pages/CampaignDetail.tsx
git commit -m "feat(campaign-summary): badge de tentativas na timeline de sequencia"
```

---

### Task 5: Revisão + deploy + verificação funcional

**Files:**
- Nenhum arquivo novo.

- [ ] **Step 1: Dispatch de revisor react-reviewer (sonnet)**

Pontos a confirmar: (a) as Tasks 2-4 não introduziram nenhuma query nova (grep por `useQuery(` no diff — deve dar zero resultados novos); (b) o accordion (Task 3) não quebrou a estrutura de `.map` nem os filtros/busca já existentes; (c) o gráfico (Task 2) só aparece para WhatsApp (`!isEmail`) e só quando há pelo menos 1 resposta (`replyCurveData.length > 0`); (d) o badge de retry (Task 4) não interfere nos outros dois badges do mesmo bloco.

- [ ] **Step 2: Confirmar com o usuário antes de aplicar no frontend de produção**

Deploy real do frontend (`git push` + "Implantar" no `dizpara-front` via Easypanel, ou via API tRPC já usada nas fases anteriores).

- [ ] **Step 3: Verificação funcional real via Playwright**

Usar dados de teste no org `1ebf2337-4e4e-4180-839b-3da2a7218f77` (via SSH/psql): criar uma campanha WhatsApp `concluida` com `started_at` preenchido, e inserir alguns `campaign_recipients` de teste (ligados a leads de teste já existentes ou criados na hora) com combinações de `retry_count > 0`, `attempted_at`, `claimed_at`, `retry_after` e `replied_at` variando (`sent_at` + `replied_at` em horas diferentes relativas a `started_at`, para o gráfico ter mais de um ponto). Confirmar: (1) accordion expande/recolhe e mostra os campos certos por destinatário; (2) gráfico "Curva de respostas" aparece com o formato de horas certo e "Tempo médio até resposta" calculado corretamente; (3) nenhum erro de console novo. Se a campanha de sequência de teste também for exercitada, confirmar o badge de tentativas na Timeline de Sequência. Remover toda a campanha de teste (e os `campaign_recipients` associados, via `ON DELETE CASCADE` ou delete explícito) ao final.

- [ ] **Step 4: Registrar no ledger**

```
## Resumo Pós-Campanha — Fase 5 (Accordion + curva de respostas + badge de retry)
Task 1: complete (commit <hash>) - buildReplyCurveData/computeAvgReplyTimeHours (funcoes puras, TDD, 7 testes)
Task 2: complete (commit <hash>, <hash>) - ReplyCurveChart + integracao em CampaignDetail
Task 3: complete (commit <hash>) - accordion por destinatario
Task 4: complete (commit <hash>) - badge de tentativas na timeline de sequencia
Task 5: complete - deploy real, verificado via Playwright com dados de teste
FASE 5: 5/5 tasks completas.
```

## Self-Review

**Cobertura:** os 3 itens do escopo da Fase 5 (accordion, gráfico de curva de respostas + tempo médio, badge de retry) estão cobertos, respectivamente, pelas Tasks 3, 1+2, e 4.

**Placeholders:** nenhum — código completo em todas as tasks, incluindo os 7 testes unitários da Task 1, o componente de gráfico completo da Task 2, o JSX completo do accordion da Task 3, e o badge da Task 4.

**Consistência de tipos:** `ReplyCurvePoint` (Task 1) tem o mesmo shape (`{ hour: number; replies: number }`) usado na prop `data` de `ReplyCurveChart` (Task 2) — sem redefinição divergente. `hasDetails`/os 5 campos lidos no accordion (Task 3) usam exatamente os nomes já confirmados em `DbCampaignRecipient` (`src/types/database.ts:289-293`, alinhados na Fase 2). `seqStep.retry_count` (Task 4) usa o mesmo nome já confirmado em `DbCampaignStep` (`src/types/database.ts:339`, também alinhado na Fase 2).

**Risco de duplicação de import verificado:** a Task 2 reaproveita os imports de `recharts` já existentes em `LazyCampaignCharts.tsx` (não duplica `AreaChart`/`Area`/etc.); a Task 3 adiciona `CaretDown`/`CaretUp` ao bloco de import já existente de `@phosphor-icons/react` em `CampaignDetail.tsx`, em vez de criar um segundo `import` (o que geraria erro de "duplicate import" no build).
