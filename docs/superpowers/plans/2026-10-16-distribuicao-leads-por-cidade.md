# Distribuição de leads por cidade — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deixar o usuário escolher, via sliders, a % de leads que cada
cidade recebe numa busca multi-cidade, em vez da divisão sempre igual de
hoje — com garantia de pelo menos 1 lead de alvo pra toda cidade com peso
> 0 (quando o total pedido permitir).

**Architecture:** Uma função pura `allocateCityTargets(weights, maxResults)`
(reimplementada em frontend e backend, mesmo contrato, sem cross-import —
convenção já estabelecida no projeto) converte % em alvo de leads por
cidade. No backend, o alvo por cidade vira um PESO POR ENTRADA que
generaliza a fórmula já existente de `slotForEntry` (hoje
`Math.ceil(remaining/entriesLeft)`, uniforme) — com pesos uniformes, a
nova fórmula reduz EXATAMENTE à antiga (testado), preservando 100% do
mecanismo de "sobra flui automaticamente" sem precisar reescrevê-lo. No
frontend, um componente de sliders calcula e mostra o alvo por cidade ao
vivo, reseta pra igual quando o conjunto de cidades muda, e manda os
pesos no payload da busca.

**Tech Stack:** TypeScript (frontend Vite/React, backend Deno Edge
Function), Vitest (frontend), Deno test (backend), `react-dom/client` +
`act` para teste de componente (projeto não usa `@testing-library/react`).

**Spec:** `docs/superpowers/specs/2026-10-16-distribuicao-leads-por-cidade-design.md`

## Global Constraints

- Nenhuma migration, nenhuma tabela nova, nenhuma Edge Function nova.
- Zero regressão no caminho sem pesos (1 cidade, ou busca em texto livre):
  comportamento idêntico ao atual, provado por teste de equivalência.
- Backend nunca confia cegamente no payload do cliente — pesos
  ausentes/inválidos caem no comportamento atual, nunca quebram a busca.
- `MAX_EFFECTIVE_CITIES = 10` (já existe, `src/features/leads/components/LeadSearchModal.tsx:34`) — teto de cidades não muda.
- Comentários em português explicando o porquê, cross-referenciando este
  plano/o design doc quando relevante — convenção do projeto (`CLAUDE.md`).

## Review Focus

- Peso do cliente não soma ~100% ou tem valor negativo (payload adulterado/corrompido) → cai no comportamento atual (divisão igual), nunca quebra a busca nem lança exceção.
- Mais pesos do que cidades (`cityWeights.length > cities.length`, estado do frontend dessincronizado) → mesmo fallback acima, sem index-out-of-bounds.
- Peso exatamente 0% numa cidade → essa cidade recebe alvo 0, sem virar `NaN`/`Infinity` no cálculo.
- `maxResults` menor que o número de cidades com peso > 0 (ex.: 5 cidades ponderadas, pedir só 3 leads) → a garantia de mínimo 1 por cidade é fisicamente impossível; cai pra distribuição proporcional pura sem reserva, sem lançar.
- Cidades de texto livre misturadas com cidades estruturadas ponderadas (array de pesos mais curto que a lista de cidades) → entradas de texto livre recebem peso uniforme de fallback, continuam participando da busca normalmente.

---

## Task 1: Backend — funções puras de alocação (`query-expansion.ts`)

**Files:**
- Modify: `supabase/functions/collect-leads/query-expansion.ts`
- Test: `supabase/functions/collect-leads/query-expansion.test.ts`

**Interfaces:**
- Produces: `isValidCityWeights(input: unknown, cityCount: number): input is number[]`, `allocateCityTargets(weights: number[], maxResults: number): number[]`, `buildEntryWeights(locTexts: (string | undefined)[], cityTargets: Map<string, number> | null, nicheCount: number): number[]`, `suffixSums(values: number[]): number[]`, `computeWeightedSlot(remaining: number, entryWeight: number, remainingWeightSum: number): number` — todas exportadas de `query-expansion.ts`, consumidas pela Task 2.

- [ ] **Step 1: Escrever os testes falhando de `allocateCityTargets`**

```ts
Deno.test('allocateCityTargets: divide proporcional quando sobra pra todos', () => {
  assertEquals(allocateCityTargets([70, 30], 10), [7, 3])
})

Deno.test('allocateCityTargets: garante minimo 1 por cidade com peso > 0 (achado do builder-check)', () => {
  // 3 cidades 5%/5%/90%, 10 leads — sem a reserva, o metodo do maior resto
  // puro zeraria uma das duas cidades de 5%. Caso motivador da feature.
  // [2,1,7] (nao [1,1,8]): pool=7, fracoes [0.35,0.35,0.30] -- as duas
  // cidades de 5% empatam no maior resto (0.35 > 0.30 da cidade de 90%),
  // empate resolvido pelo indice original menor. Corrigido via ruling
  // registrado no ledger da Task 1 (achado do proprio implementador).
  assertEquals(allocateCityTargets([5, 5, 90], 10), [2, 1, 7])
})

Deno.test('allocateCityTargets: maxResults menor que nº de cidades ponderadas -- sem reserva, proporcional puro', () => {
  assertEquals(allocateCityTargets([5, 5, 90], 2), [0, 0, 2])
})

Deno.test('allocateCityTargets: cidade com peso 0 fica de fora', () => {
  assertEquals(allocateCityTargets([0, 100], 10), [0, 10])
})

Deno.test('allocateCityTargets: 1 cidade so -- recebe o total', () => {
  assertEquals(allocateCityTargets([100], 50), [50])
})

Deno.test('allocateCityTargets: lista vazia -- lista vazia', () => {
  assertEquals(allocateCityTargets([], 50), [])
})

Deno.test('allocateCityTargets: soma dos alvos sempre bate com maxResults exato', () => {
  for (const [weights, max] of [[[33, 33, 34], 100], [[60, 40], 7], [[20, 20, 20, 20, 20], 11]] as [number[], number][]) {
    const targets = allocateCityTargets(weights, max)
    assertEquals(targets.reduce((a, b) => a + b, 0), max)
  }
})
```

- [ ] **Step 2: Rodar os testes e confirmar que falham**

Run: `deno test supabase/functions/collect-leads/query-expansion.test.ts`
Expected: FAIL com `allocateCityTargets is not defined` (ou erro de import).

- [ ] **Step 3: Implementar `allocateCityTargets(weights: number[], maxResults: number): number[]` em `query-expansion.ts`**

Algoritmo (método do maior resto com reserva de 1 por cidade com peso > 0,
quando `maxResults >= número de cidades com peso > 0`; senão cai pro
método do maior resto puro sem reserva — ver design doc, seção "Backend —
alocação ponderada"):
1. `n = weights.length`; `n===0` → `[]`; `n===1` → `[maxResults]`.
2. `nonZeroCount` = quantas entradas de `weights` são `> 0`.
3. `canReserve = maxResults >= nonZeroCount` (e `nonZeroCount > 0`).
4. `reserved[i] = (canReserve && weights[i] > 0) ? 1 : 0`; `pool = maxResults - sum(reserved)`.
5. `totalWeight = sum(weights)` (guarda contra `<= 0`: distribui `pool` igualmente entre as `nonZeroCount` cidades, ou retorna zeros se `nonZeroCount === 0`).
6. `raw[i] = pool * weights[i] / totalWeight`; `floor[i] = Math.floor(raw[i])`; `remainder = pool - sum(floor)`.
7. Ordena índices por `raw[i] - floor[i]` decrescente (empate: índice original crescente); distribui `remainder` pontos extras aos primeiros dessa ordem.
8. `final[i] = reserved[i] + floor[i] + (1 se recebeu ponto extra)`.

- [ ] **Step 4: Rodar os testes e confirmar que passam**

Run: `deno test supabase/functions/collect-leads/query-expansion.test.ts`
Expected: PASS em todos os testes de `allocateCityTargets`.

- [ ] **Step 5: Escrever os testes falhando de `isValidCityWeights`, `suffixSums`, `buildEntryWeights` e `computeWeightedSlot`**

```ts
Deno.test('isValidCityWeights: nao-array -- invalido', () => {
  assertEquals(isValidCityWeights('nao-e-array', 3), false)
})

Deno.test('isValidCityWeights: mais pesos do que cidades -- invalido', () => {
  assertEquals(isValidCityWeights([50, 50, 50], 2), false)
})

Deno.test('isValidCityWeights: valor negativo -- invalido', () => {
  assertEquals(isValidCityWeights([-10, 110], 2), false)
})

Deno.test('isValidCityWeights: valor nao-finito (NaN/Infinity) -- invalido', () => {
  assertEquals(isValidCityWeights([NaN, 100], 2), false)
  assertEquals(isValidCityWeights([Infinity, 0], 2), false)
})

Deno.test('isValidCityWeights: soma longe de 100 -- invalido', () => {
  assertEquals(isValidCityWeights([10, 10], 2), false)
})

Deno.test('isValidCityWeights: lista vazia -- invalido (nada pra ponderar)', () => {
  assertEquals(isValidCityWeights([], 2), false)
})

Deno.test('isValidCityWeights: pesos validos, soma 100, dentro do nº de cidades -- valido', () => {
  assertEquals(isValidCityWeights([70, 30], 2), true)
  assertEquals(isValidCityWeights([40, 60], 3), true) // menos pesos que cidades (texto livre no resto) -- ok
})

Deno.test('suffixSums: soma do fim para o comeco', () => {
  assertEquals(suffixSums([1, 2, 3]), [6, 5, 3])
})

Deno.test('suffixSums: lista vazia', () => {
  assertEquals(suffixSums([]), [])
})

Deno.test('buildEntryWeights: sem cityTargets -- peso uniforme 1 pra tudo (caminho legado)', () => {
  assertEquals(buildEntryWeights(['SP', 'RJ', undefined], null, 2), [1, 1, 1])
})

Deno.test('buildEntryWeights: com cityTargets -- peso = alvo da cidade / nº de nichos', () => {
  const targets = new Map([['SP', 6], ['RJ', 4]])
  assertEquals(buildEntryWeights(['SP', 'RJ'], targets, 2), [3, 2])
})

Deno.test('buildEntryWeights: cidade de texto livre fora do map -- peso uniforme de fallback (1)', () => {
  const targets = new Map([['SP', 10]])
  assertEquals(buildEntryWeights(['SP', 'Bairro Qualquer'], targets, 1), [10, 1])
})

Deno.test('computeWeightedSlot: remainingWeightSum <= 0 -- devolve remaining inteiro', () => {
  assertEquals(computeWeightedSlot(7, 1, 0), 7)
})

Deno.test('computeWeightedSlot: equivalencia com a formula legada (peso uniforme)', () => {
  // Math.ceil(remaining/entriesLeft) == computeWeightedSlot(remaining, 1, entriesLeft)
  // prova que o caminho sem pesos fica byte-a-byte identico ao atual.
  for (const [remaining, entriesLeft] of [[50, 4], [17, 3], [1, 5], [9, 9]]) {
    assertEquals(computeWeightedSlot(remaining, 1, entriesLeft), Math.ceil(remaining / entriesLeft))
  }
})
```

- [ ] **Step 6: Rodar os testes e confirmar que falham**

Run: `deno test supabase/functions/collect-leads/query-expansion.test.ts`
Expected: FAIL (funções ainda não existem).

- [ ] **Step 7: Implementar `isValidCityWeights`, `suffixSums`, `buildEntryWeights` e `computeWeightedSlot` em `query-expansion.ts`**

```ts
export function isValidCityWeights(input: unknown, cityCount: number): input is number[] {
  if (!Array.isArray(input)) return false
  if (input.length === 0 || input.length > cityCount) return false
  if (!input.every((w): w is number => typeof w === 'number' && Number.isFinite(w) && w >= 0)) return false
  const sum = input.reduce((a, b) => a + b, 0)
  return Math.abs(sum - 100) < 1
}

export function suffixSums(values: number[]): number[] {
  const out = new Array(values.length)
  let acc = 0
  for (let i = values.length - 1; i >= 0; i--) { acc += values[i]; out[i] = acc }
  return out
}

export function computeWeightedSlot(remaining: number, entryWeight: number, remainingWeightSum: number): number {
  if (remainingWeightSum <= 0) return remaining
  return Math.ceil(remaining * entryWeight / remainingWeightSum)
}
```

`buildEntryWeights`: para cada `locText` da lista, se `cityTargets` não é
null e tem uma entrada pra esse `locText`, devolve `cityTargets.get(locText) / nicheCount`; senão devolve `1` (peso uniforme de fallback — mesmo
valor usado no caminho totalmente sem pesos, garante que texto livre e o
caminho legado se comportam igual).

- [ ] **Step 8: Rodar todos os testes do arquivo e confirmar que passam**

Run: `deno test supabase/functions/collect-leads/query-expansion.test.ts`
Expected: PASS em todos (os já existentes de `parseCommaList`/`sanitizeCodigoIbgeList` + os novos).

- [ ] **Step 9: Commit**

```bash
git add supabase/functions/collect-leads/query-expansion.ts supabase/functions/collect-leads/query-expansion.test.ts
git commit -m "feat(leads): funcoes puras de alocacao ponderada por cidade"
```

---

## Task 2: Backend — integrar no loop de `collect-leads/index.ts`

**Files:**
- Modify: `supabase/functions/collect-leads/index.ts` (interface `CollectRequest` ~linha 86-99; import de `query-expansion.ts` ~linha 8; bloco de montagem de `initialEntries` ~linha 1005-1017; loop principal, linhas 1116-1122)

**Interfaces:**
- Consumes: `isValidCityWeights`, `allocateCityTargets`, `buildEntryWeights`, `suffixSums`, `computeWeightedSlot` (Task 1, `query-expansion.ts`).

- [ ] **Step 1: Adicionar `cityWeights?: number[]` na interface `CollectRequest`**

```ts
// Pesos (%) de distribuicao por cidade -- mesma ordem das primeiras N
// posicoes de `cities` (N = cityWeights.length), definidos pelos sliders
// do LeadSearchModal. Ausente/invalido = divisao igual (comportamento
// atual). Ver docs/superpowers/specs/2026-10-16-distribuicao-leads-por-cidade-design.md.
cityWeights?: number[]
```

- [ ] **Step 2: Estender o import de `query-expansion.ts`**

```ts
import { parseCommaList, sanitizeCodigoIbgeList, isValidCityWeights, allocateCityTargets, buildEntryWeights, suffixSums, computeWeightedSlot } from './query-expansion.ts'
```

- [ ] **Step 3: Validar `body.cityWeights` e montar `cityTargetsMap`, logo depois do bloco que monta `initialEntries` (linha ~1017, antes de `// ── Collect loop`)**

```ts
// Pesos de distribuicao por cidade -- nunca confia cegamente no cliente
// (mesma disciplina de sanitizeCodigoIbgeList acima): invalido (ver
// isValidCityWeights, testado na Task 1) cai no comportamento atual
// (divisao igual via buildEntryWeights com map=null).
const validCityWeights = multiCity && isValidCityWeights(body.cityWeights, cities.length)
  ? body.cityWeights
  : null

const cityTargetsMap = validCityWeights
  ? new Map(cities.slice(0, validCityWeights.length).map((c, idx) => [c, allocateCityTargets(validCityWeights, maxResults)[idx]]))
  : null

const entryWeights = buildEntryWeights(initialEntries.map(e => e.locText), cityTargetsMap, nicheList.length)
const remainingWeightSums = suffixSums(entryWeights)
```

- [ ] **Step 4: Substituir o cálculo de `entriesLeft`/`slotForEntry` dentro do loop (linhas ~1120-1122)**

```ts
// ANTES:
// const entriesLeft = (isMulti && i < initialEntries.length) ? initialEntries.length - i : 1
// const slotForEntry = Math.ceil(remaining / entriesLeft)
//
// DEPOIS -- generaliza a mesma formula com peso por entrada; com pesos
// uniformes (sem cityWeights valido) reduz EXATAMENTE a formula antiga,
// provado pelo teste de equivalencia da Task 1.
const withinInitial = isMulti && i < initialEntries.length
const slotForEntry = withinInitial
  ? computeWeightedSlot(remaining, entryWeights[i], remainingWeightSums[i])
  : remaining
```

- [ ] **Step 5: Verificar tipos**

Run: `deno check supabase/functions/collect-leads/index.ts`
Expected: sem erros.

- [ ] **Step 6: Rodar a suíte Deno completa do diretório**

Run: `deno test supabase/functions/collect-leads/`
Expected: PASS em todos os arquivos (nenhuma regressão nos testes existentes).

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/collect-leads/index.ts
git commit -m "feat(leads): aplica peso por cidade na alocacao de slots do collect-leads"
```

---

## Task 3: Frontend — funções puras de pesos (`src/shared/lib/cityWeights.ts`)

**Files:**
- Create: `src/shared/lib/cityWeights.ts`
- Test: `src/shared/lib/cityWeights.test.ts`

**Interfaces:**
- Produces: `allocateCityTargets(weights: number[], maxResults: number): number[]` (MESMO contrato/algoritmo da Task 1, reimplementado aqui — projeto não faz cross-import frontend↔backend), `equalWeights(cityIds: string[]): Record<string, number>`, `rebalanceWeights(current: Record<string, number>, changedId: string, newValue: number): Record<string, number>`.

- [ ] **Step 1: Escrever os testes falhando de `allocateCityTargets` (mesmos casos da Task 1, Vitest)**

```ts
import { describe, it, expect } from 'vitest'
import { allocateCityTargets, equalWeights, rebalanceWeights } from './cityWeights'

describe('allocateCityTargets', () => {
  it('divide proporcional quando sobra pra todos', () => {
    expect(allocateCityTargets([70, 30], 10)).toEqual([7, 3])
  })
  it('garante minimo 1 por cidade com peso > 0', () => {
    // [2,1,7] (nao [1,1,8]) -- ver ruling no ledger da Task 1/3: pool=7,
    // fracoes [0.35,0.35,0.30], as duas cidades de 5% empatam no maior
    // resto, empate pelo indice menor.
    expect(allocateCityTargets([5, 5, 90], 10)).toEqual([2, 1, 7])
  })
  it('maxResults menor que nº de cidades ponderadas -- proporcional puro, sem reserva', () => {
    expect(allocateCityTargets([5, 5, 90], 2)).toEqual([0, 0, 2])
  })
  it('cidade com peso 0 fica de fora', () => {
    expect(allocateCityTargets([0, 100], 10)).toEqual([0, 10])
  })
  it('soma dos alvos sempre bate com maxResults', () => {
    expect(allocateCityTargets([33, 33, 34], 100).reduce((a, b) => a + b, 0)).toBe(100)
  })
})
```

- [ ] **Step 2: Rodar e confirmar que falham**

Run: `pnpm vitest run src/shared/lib/cityWeights.test.ts`
Expected: FAIL (módulo não existe).

- [ ] **Step 3: Implementar `allocateCityTargets` em `src/shared/lib/cityWeights.ts`**

Mesmo algoritmo do Step 3 da Task 1 (reserva de 1 por cidade com peso > 0
quando `maxResults` permite, senão método do maior resto puro). Comentário
no topo do arquivo referenciando `supabase/functions/collect-leads/query-expansion.ts` como o espelho backend, igual ao padrão já usado em
`src/shared/lib/metaHealthErrors.ts` (comentário cross-referenciando o
arquivo irmão do outro lado).

- [ ] **Step 4: Rodar e confirmar que passam**

Run: `pnpm vitest run src/shared/lib/cityWeights.test.ts`
Expected: PASS nos testes de `allocateCityTargets`.

- [ ] **Step 5: Escrever os testes falhando de `equalWeights` e `rebalanceWeights`**

```ts
describe('equalWeights', () => {
  it('2 cidades -- 50/50', () => {
    expect(equalWeights(['a', 'b'])).toEqual({ a: 50, b: 50 })
  })
  it('3 cidades -- soma 100, diferenca maxima de 1 entre elas', () => {
    const w = equalWeights(['a', 'b', 'c'])
    expect(Object.values(w).reduce((x, y) => x + y, 0)).toBe(100)
    expect(Math.max(...Object.values(w)) - Math.min(...Object.values(w))).toBeLessThanOrEqual(1)
  })
  it('lista vazia -- objeto vazio', () => {
    expect(equalWeights([])).toEqual({})
  })
})

describe('rebalanceWeights', () => {
  it('2 cidades -- mexer numa ajusta a outra pro complemento', () => {
    expect(rebalanceWeights({ a: 50, b: 50 }, 'a', 70)).toEqual({ a: 70, b: 30 })
  })
  it('extremo -- arrastar pra 100 zera a outra', () => {
    expect(rebalanceWeights({ a: 50, b: 50 }, 'a', 100)).toEqual({ a: 100, b: 0 })
  })
  it('as outras cidades com peso 0 nao viram negativas quando a mexida sobe', () => {
    const result = rebalanceWeights({ a: 100, b: 0, c: 0 }, 'b', 20)
    expect(result.b).toBe(20)
    expect(result.a).toBeGreaterThanOrEqual(0)
    expect(result.c).toBeGreaterThanOrEqual(0)
    expect(Object.values(result).reduce((x, y) => x + y, 0)).toBe(100)
  })
  it('3+ cidades -- sempre fecha em 100 e a cidade mexida recebe exatamente o valor pedido', () => {
    const result = rebalanceWeights({ a: 33, b: 33, c: 34 }, 'a', 60)
    expect(result.a).toBe(60)
    expect(Object.values(result).reduce((x, y) => x + y, 0)).toBe(100)
    expect(result.b).toBeGreaterThanOrEqual(0)
    expect(result.c).toBeGreaterThanOrEqual(0)
  })
})
```

- [ ] **Step 6: Rodar e confirmar que falham**

Run: `pnpm vitest run src/shared/lib/cityWeights.test.ts`
Expected: FAIL (`equalWeights`/`rebalanceWeights` não existem).

- [ ] **Step 7: Implementar `equalWeights` e `rebalanceWeights`**

`equalWeights`: divide 100 igualmente (`Math.floor(100/n)`), distribui o
resto (`100 - floor*n`) 1 a 1 pelas primeiras cidades da lista.

`rebalanceWeights`: clampa `newValue` em `[0,100]`; `delta = newValue -
current[changedId]`; redistribui `-delta` pelas OUTRAS cidades
proporcionalmente ao peso atual delas entre si (se a soma das outras for
0, distribui `-delta` igualmente entre elas); nunca deixa nenhuma abaixo
de 0; ajuste final de arredondamento pra garantir soma exata de 100
(mesmo espírito do maior resto da Task 1/3, aplicado aqui só nas
"outras" cidades, já que a mexida mantém o valor exato pedido). Algoritmo
exato de redistribuição proporcional fica a seu critério, desde que as
propriedades acima (testadas) se mantenham.

- [ ] **Step 8: Rodar a suíte completa do arquivo e confirmar que passa**

Run: `pnpm vitest run src/shared/lib/cityWeights.test.ts`
Expected: PASS em todos.

- [ ] **Step 9: Commit**

```bash
git add src/shared/lib/cityWeights.ts src/shared/lib/cityWeights.test.ts
git commit -m "feat(leads): funcoes puras de pesos por cidade no frontend"
```

---

## Task 4: Frontend — componente `CityWeightSliders`

**Files:**
- Create: `src/shared/ui/city-weight-sliders.tsx`
- Test: `src/shared/ui/city-weight-sliders.test.tsx`

**Interfaces:**
- Consumes: `allocateCityTargets` (Task 3, para calcular o nº de leads exibido por linha); `Municipio` (`src/shared/lib/municipiosIndex.ts`, já existe — `{codigoIbge, nome, uf, lat, lng}`).
- Produces: `export function CityWeightSliders(props: { cities: Municipio[]; weights: Record<string, number>; onWeightsChange: (weights: Record<string, number>) => void; onReset: () => void; maxResults: number }): JSX.Element` — consumida pela Task 5.

- [ ] **Step 1: Escrever o teste falhando**

```tsx
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { CityWeightSliders } from './city-weight-sliders'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
const cities = [
  { codigoIbge: '1', nome: 'Vitória da Conquista', uf: 'BA', lat: 0, lng: 0 },
  { codigoIbge: '2', nome: 'Salvador', uf: 'BA', lat: 0, lng: 0 },
]

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('CityWeightSliders', () => {
  it('renderiza uma linha por cidade com nome, UF e nº de leads calculado', async () => {
    const onWeightsChange = vi.fn()
    const onReset = vi.fn()
    await act(async () => {
      root.render(
        <CityWeightSliders
          cities={cities}
          weights={{ '1': 70, '2': 30 }}
          onWeightsChange={onWeightsChange}
          onReset={onReset}
          maxResults={10}
        />,
      )
    })
    expect(container.textContent).toContain('Vitória da Conquista')
    expect(container.textContent).toContain('Salvador')
    expect(container.textContent).toContain('7')
    expect(container.textContent).toContain('3')
  })

  it('arrastar o slider de uma cidade chama onWeightsChange com os pesos rebalanceados', async () => {
    const onWeightsChange = vi.fn()
    await act(async () => {
      root.render(
        <CityWeightSliders
          cities={cities}
          weights={{ '1': 50, '2': 50 }}
          onWeightsChange={onWeightsChange}
          onReset={vi.fn()}
          maxResults={10}
        />,
      )
    })
    const sliders = container.querySelectorAll('input[type="range"]')
    // Object.defineProperty(..., {value, configurable:true}) sem writable:true
    // deixa `value` somente-leitura -- React tenta reescrever o DOM de volta
    // pro valor controlado depois do act() e lança TypeError nao-capturado
    // (achado ao vivo na Task 4). Mesmo padrao do setter nativo ja usado em
    // src/shared/ui/radius-map.test.tsx:84.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(sliders[0], '70')
      sliders[0].dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(onWeightsChange).toHaveBeenCalled()
  })

  it('botao de redefinir chama onReset', async () => {
    const onReset = vi.fn()
    await act(async () => {
      root.render(
        <CityWeightSliders cities={cities} weights={{ '1': 70, '2': 30 }} onWeightsChange={vi.fn()} onReset={onReset} maxResults={10} />,
      )
    })
    const resetButton = Array.from(container.querySelectorAll('button')).find(b => /redefinir/i.test(b.textContent ?? ''))
    await act(async () => { resetButton?.click() })
    expect(onReset).toHaveBeenCalledTimes(1)
  })
})
```

- [ ] **Step 2: Rodar e confirmar que falha**

Run: `pnpm vitest run src/shared/ui/city-weight-sliders.test.tsx`
Expected: FAIL (componente não existe).

- [ ] **Step 3: Implementar `CityWeightSliders` em `src/shared/ui/city-weight-sliders.tsx`**

Uma linha por cidade em `props.cities`: nome — UF, `<input type="range" min={0} max={100}>` com `value={weights[city.codigoIbge] ?? 0}`, `onChange` chamando `onWeightsChange(rebalanceWeights(weights, city.codigoIbge, Number(e.target.value)))` (importar `rebalanceWeights`/`allocateCityTargets` da Task 3). Número de leads por linha: `allocateCityTargets(cities.map(c => weights[c.codigoIbge] ?? 0), maxResults)[index]`, mostrado junto com a %. Botão "Redefinir para igual" chama `props.onReset()`. Reusar classes Tailwind já usadas no slider de raio (`src/shared/ui/radius-map.tsx`) pra manter o mesmo visual.

- [ ] **Step 4: Rodar e confirmar que passa**

Run: `pnpm vitest run src/shared/ui/city-weight-sliders.test.tsx`
Expected: PASS em todos.

- [ ] **Step 5: Typecheck e lint**

Run: `pnpm tsc -b` e `pnpm eslint src/shared/ui/city-weight-sliders.tsx src/shared/ui/city-weight-sliders.test.tsx`
Expected: sem erros.

- [ ] **Step 6: Commit**

```bash
git add src/shared/ui/city-weight-sliders.tsx src/shared/ui/city-weight-sliders.test.tsx
git commit -m "feat(leads): componente de sliders de distribuicao por cidade"
```

---

## Task 5: Frontend — integrar no `LeadSearchModal.tsx`

**Files:**
- Modify: `src/features/leads/components/LeadSearchModal.tsx`

**Interfaces:**
- Consumes: `CityWeightSliders` (Task 4); `equalWeights` (Task 3); `capEffectiveCities` (já existe, `src/shared/lib/capEffectiveCities.ts`).

- [ ] **Step 1: Importar as novas dependências**

```ts
import { CityWeightSliders } from '@/shared/ui/city-weight-sliders'
import { equalWeights } from '@/shared/lib/cityWeights'
```

- [ ] **Step 2: Adicionar o estado `cityWeights` e um `useMemo` pra `effectiveCities`**

Hoje `effectiveCities` só existe DENTRO do `useEffect` de sincronização
(linhas 217-222) — levantar pra um `useMemo` reaproveitável pelo render:

```ts
const [cityWeights, setCityWeights] = useState<Record<string, number>>({})
const effectiveCities = useMemo(
  () => (radiusMode ? capEffectiveCities(selectedCities, nearbyCities, MAX_EFFECTIVE_CITIES) : selectedCities),
  [radiusMode, selectedCities, nearbyCities],
)
```

Ajustar o `useEffect` de sincronização (linha 217-222) pra usar esse
`effectiveCities` em vez de recalculá-lo inline.

- [ ] **Step 3: Resetar `cityWeights` pra igual sempre que o CONJUNTO de `effectiveCities` mudar**

```ts
const effectiveCityIdsRef = useRef('')
useEffect(() => {
  const ids = effectiveCities.map(c => c.codigoIbge).sort().join(',')
  if (ids !== effectiveCityIdsRef.current) {
    effectiveCityIdsRef.current = ids
    setCityWeights(equalWeights(effectiveCities.map(c => c.codigoIbge)))
  }
}, [effectiveCities])
```

- [ ] **Step 4: Renderizar `<CityWeightSliders>` quando houver mais de 1 cidade efetiva**

Logo após o bloco do modo raio (depois da linha 1225, dentro do mesmo
`<div className="space-y-5">`):

```tsx
{effectiveCities.length > 1 && (
  <CityWeightSliders
    cities={effectiveCities}
    weights={cityWeights}
    onWeightsChange={setCityWeights}
    onReset={() => setCityWeights(equalWeights(effectiveCities.map(c => c.codigoIbge)))}
    maxResults={maxResults || 50}
  />
)}
```

- [ ] **Step 5: Incluir os pesos no payload do submit (dentro de `onSubmit`, no `body` do `fetch`, ~linha 361-367)**

```ts
...(effectiveCities.length > 1
  ? { cityWeights: effectiveCities.map(c => cityWeights[c.codigoIbge] ?? 0) }
  : {}),
```

- [ ] **Step 6: Verificar tipos**

Run: `pnpm tsc -b`
Expected: sem erros.

- [ ] **Step 7: Rodar a suíte completa de testes**

Run: `pnpm vitest run`
Expected: PASS em todos os arquivos (nenhuma regressão).

- [ ] **Step 8: Build de produção**

Run: `pnpm build`
Expected: build limpo (nunca `tsc --noEmit -p .` — é no-op silencioso nesse projeto).

- [ ] **Step 9: Lint**

Run: `pnpm eslint src/features/leads/components/LeadSearchModal.tsx`
Expected: sem erros.

- [ ] **Step 10: Commit**

```bash
git add src/features/leads/components/LeadSearchModal.tsx
git commit -m "feat(leads): integra sliders de distribuicao por cidade no modal de busca"
```

---

## Task 6: QA ao vivo em produção

**Files:** nenhum (verificação, sem código novo).

- [ ] **Step 1: Deploy do backend** (`collect-leads/index.ts` + `query-expansion.ts`) via SSH, seguindo `docs/runbooks/deploy-backend-vps.md` — restart só do container `functions`, confirmar boot saudável (sem worker boot error) via request real ao endpoint.

- [ ] **Step 2: Deploy do frontend** via `deploymentUrl` do Easypanel (`Acessos/Easypanel.md`) — confirmar por CONTEÚDO real do chunk novo (grep de string literal, ex. "Redefinir para igual"), nunca só pelo hash do `index-*.js`.

- [ ] **Step 3: QA visual** — abrir `/leads`, "Buscar leads", selecionar 2+ cidades (autocomplete ou raio), confirmar que os sliders aparecem, que mexer num ajusta os outros proporcionalmente, que o número de leads por linha muda ao vivo com "Buscar até", e que "Redefinir para igual" funciona. Testar em claro e escuro.

- [ ] **Step 4: Busca real pequena** (poucos leads, respeitando a cota) com 2 cidades em proporção desigual (ex.: 20%/80%) — confirmar no banco (`leads` por cidade) ou na lista de leads que a proporção entregue bate aproximadamente com o pedido, dentro do que o Google realmente tinha disponível.

- [ ] **Step 5: Confirmar regressão zero** — uma busca com 1 cidade só (sem sliders visíveis) continua funcionando exatamente como antes.
