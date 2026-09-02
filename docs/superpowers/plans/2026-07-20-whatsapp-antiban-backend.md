# WhatsApp Anti-Ban v2 — Backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add spintax, jittered daily caps, global cross-chip dedup, automatic rest pauses, an engagement sentinel, read-receipts, work-hour jitter, and a reply-rate signal for the chip health score — all inside the existing WhatsApp send/receive pipeline, with zero proxy usage.

**Architecture:** Every new behavior is a small pure function in `supabase/functions/_shared/` (unit-tested in isolation with Deno's test runner), wired into the two near-duplicated send loops in `send-whatsapp/index.ts` (multi-instance ~530–1105, legacy ~1108–1823) via small hooks at exact, pre-identified locations. Two new migrations (261, 262) add columns/constraints and extend two existing RPCs (`atomic_increment_sent_today`, `resume_campaign`) by re-creating them with the same signature. A third migration (263) extends `get_instance_health` to fold in reply rate once `replied_at` exists. The `whatsapp-webhook` function gets two additions: persisting `replied_at` for the sentinel, and a best-effort "mark as read" call.

**Tech Stack:** Deno Edge Functions (Supabase), PostgreSQL/plpgsql migrations, Deno's built-in test runner (`https://deno.land/std@0.224.0/assert/mod.ts`), TypeScript mirror files for the frontend (no build step — plain `.ts`).

## Global Constraints

- **No proxy.** Never introduce proxy configuration, IP rotation, or any network-layer indirection — explicitly out of scope per the user.
- **Every per-message hook must be added to BOTH send loops** (multi-instance and legacy) in `send-whatsapp/index.ts` — they are independent code paths, not shared functions.
- **Never rewrite `atomic_increment_sent_today` or `resume_campaign` from memory.** Each migration that touches them starts from the exact current body quoted in this plan (migration 164 and 239 respectively) and adds only the stated delta.
- **`pause_reason` CHECK constraint**: drop it by dynamic lookup (`pg_constraint` + `pg_get_constraintdef`), never by guessing the constraint's name — the exact name was never verified against the live DB.
- **Cap jitter is TypeScript-only**, computed at request time — never embedded in SQL, never persisted (fully deterministic from `(instanceId, dateBRT)` so repeated cron invocations agree without any new DB state).
- **Spintax resolves before template variable substitution** (`{nome}`, `{empresa}`, etc.), in both loops, so `{Oi {nome}|Olá {nome}}` works and lead data containing `|` cannot break spintax parsing.
- **Deno test/check commands** (matches this repo's established convention): `deno test supabase/functions/_shared/<file>.test.ts` and `deno check supabase/functions/<dir>/index.ts`. A pre-existing `deno check` baseline of unrelated `never`-type errors exists across this codebase — do not try to fix those; only ensure no *new* error category appears.
- **Migration numbering**: next free number is **261** (last existing is `260_knowledge_base_file_upload.sql`).
- **Deploy is manual via SSH** (self-hosted, no CI/CD) — the last task in this plan is a guided deploy checklist, not an automated script.

---

## File Structure

| File | Responsibility |
|---|---|
| `supabase/functions/_shared/spintax.ts` (new) | Pure `resolveSpintax(text, rand?)` — resolves `{a\|b\|c}` groups. |
| `supabase/functions/_shared/spintax.test.ts` (new) | Unit tests for spintax. |
| `src/lib/spintax.ts` (new) | Frontend mirror of spintax.ts (for future live preview use). |
| `supabase/functions/_shared/cap-jitter.ts` (new) | Pure `jitterDailyCap(cap, seedKey, dateBRT)` — deterministic ±10% jitter via FNV-1a hash. |
| `supabase/functions/_shared/cap-jitter.test.ts` (new) | Unit tests for cap-jitter. |
| `supabase/functions/send-whatsapp/index.ts` (modify) | Wire spintax, cap-jitter, global dedup, rest pauses, sentinel check, work-hour jitter into both loops. |
| `supabase/functions/whatsapp-webhook/index.ts` (modify) | Persist `replied_at` for the sentinel; best-effort mark-as-read. |
| `supabase/migrations/261_rest_pauses.sql` (new) | `sends_since_rest`, `rest_threshold` columns + extend `atomic_increment_sent_today`. |
| `supabase/migrations/262_engagement_sentinel.sql` (new) | `replied_at`, `sentinel_baseline_sent` columns + `pause_reason` CHECK + extend `resume_campaign`. |
| `supabase/migrations/263_health_reply_rate.sql` (new) | Extend `get_instance_health` with reply-rate signal, using `replied_at` from migration 262. |

---

### Task 1: `_shared/spintax.ts` — spintax resolver

**Files:**
- Create: `supabase/functions/_shared/spintax.ts`
- Test: `supabase/functions/_shared/spintax.test.ts`

**Interfaces:**
- Produces: `resolveSpintax(text: string, rand: () => number = Math.random): string` — later tasks (Task 4) import this exact signature.

- [ ] **Step 1: Write the failing tests**

```typescript
// supabase/functions/_shared/spintax.test.ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { resolveSpintax } from './spintax.ts'

Deno.test('resolveSpintax - texto sem chaves passa intacto', () => {
  assertEquals(resolveSpintax('Olá, tudo bem?'), 'Olá, tudo bem?')
})

Deno.test('resolveSpintax - grupo simples escolhe uma das opções', () => {
  const result = resolveSpintax('{Oi|Olá|E aí}')
  assertEquals(['Oi', 'Olá', 'E aí'].includes(result), true)
})

Deno.test('resolveSpintax - determinismo com rand injetado', () => {
  assertEquals(resolveSpintax('{a|b|c}', () => 0), 'a')
  assertEquals(resolveSpintax('{a|b|c}', () => 0.5), 'b')
  assertEquals(resolveSpintax('{a|b|c}', () => 0.99), 'c')
})

Deno.test('resolveSpintax - grupo sem pipe fica intacto (variável de template)', () => {
  assertEquals(resolveSpintax('Oi {nome}, tudo bem?'), 'Oi {nome}, tudo bem?')
})

Deno.test('resolveSpintax - aninhamento com variável de template dentro de opção', () => {
  const result = resolveSpintax('{Oi {nome}|Olá {nome}}', () => 0)
  assertEquals(result, 'Oi {nome}')
  const result2 = resolveSpintax('{Oi {nome}|Olá {nome}}', () => 0.9)
  assertEquals(result2, 'Olá {nome}')
})

Deno.test('resolveSpintax - chaves desbalanceadas passam intactas (nunca lança)', () => {
  assertEquals(resolveSpintax('Oi {nome, tudo bem?'), 'Oi {nome, tudo bem?')
  assertEquals(resolveSpintax('Oi nome}, tudo bem?'), 'Oi nome}, tudo bem?')
  assertEquals(resolveSpintax('{a|b'), '{a|b')
})

Deno.test('resolveSpintax - distribuição aproximadamente uniforme com Math.random real', () => {
  const counts: Record<string, number> = { a: 0, b: 0, c: 0 }
  for (let i = 0; i < 300; i++) {
    counts[resolveSpintax('{a|b|c}')]++
  }
  assertEquals(counts.a > 0 && counts.b > 0 && counts.c > 0, true)
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `deno test supabase/functions/_shared/spintax.test.ts`
Expected: FAIL — `spintax.ts` does not exist yet (module not found).

- [ ] **Step 3: Write the implementation**

```typescript
// supabase/functions/_shared/spintax.ts
// Manter em sincronia com src/lib/spintax.ts (espelho para o frontend)
//
// Resolve grupos spintax {opção1|opção2|opção3} escolhendo uma opção
// aleatoriamente por grupo, do mais interno para o mais externo. Grupos sem
// pipe (ex: {nome}) são deixados intactos — são variáveis de template
// resolvidas depois pelo sender, não spintax. Chaves desbalanceadas nunca
// lançam: o texto original é devolvido como está.
//
// Resolvido ANTES da substituição de variáveis de template para permitir
// aninhamento como "{Oi {nome}|Olá {nome}}" e para que dados do lead
// contendo "|" nunca sejam interpretados como spintax (a substituição de
// variáveis acontece depois, sobre o resultado já resolvido).
export function resolveSpintax(text: string, rand: () => number = Math.random): string {
  let result = text
  // Processa do grupo mais interno para o mais externo, repetindo até não
  // haver mais nenhum grupo resolvível — permite aninhamento arbitrário.
  for (let guard = 0; guard < 100; guard++) {
    const match = findInnermostGroup(result)
    if (!match) break
    const { start, end, content } = match
    const options = splitTopLevel(content)
    if (options.length <= 1) {
      // Sem pipe de nível superior: não é spintax (ex: variável {nome}) —
      // deixa intacto e para de tentar resolver este grupo específico.
      break
    }
    const chosen = options[Math.floor(rand() * options.length)]
    result = result.slice(0, start) + chosen + result.slice(end)
  }
  return result
}

// Encontra o grupo {…} mais interno (sem chaves aninhadas dentro dele) e
// balanceado. Retorna null se não houver nenhum grupo balanceado restante.
function findInnermostGroup(text: string): { start: number; end: number; content: string } | null {
  let deepestStart = -1
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') {
      depth++
      deepestStart = i
    } else if (text[i] === '}') {
      if (depth === 0) continue // '}' sem '{' correspondente — ignora
      depth--
      if (deepestStart !== -1) {
        return { start: deepestStart, end: i + 1, content: text.slice(deepestStart + 1, i) }
      }
    }
  }
  return null
}

// Divide o conteúdo em opções separadas por '|' de nível superior (não há
// chaves aninhadas dentro de um grupo mais interno, então isto é uma
// divisão simples por '|').
function splitTopLevel(content: string): string[] {
  return content.split('|')
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `deno test supabase/functions/_shared/spintax.test.ts`
Expected: PASS (8/8)

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/spintax.ts supabase/functions/_shared/spintax.test.ts
git commit -m "feat(antiban): adiciona resolveSpintax para variação {a|b|c} nas mensagens"
```

---

### Task 2: `src/lib/spintax.ts` — frontend mirror

**Files:**
- Create: `src/lib/spintax.ts`

**Interfaces:**
- Consumes: nothing (self-contained, mirrors Task 1's implementation byte-for-byte in TS syntax already valid for both Deno and the frontend bundler).
- Produces: `resolveSpintax(text: string, rand?: () => number): string` — available for future live-preview UI (not wired into any component in this plan; A1 scope is backend-only per the design spec).

- [ ] **Step 1: Create the mirror file**

```typescript
// src/lib/spintax.ts
// Manter em sincronia com supabase/functions/_shared/spintax.ts (mesma lógica no backend)
//
// Resolve grupos spintax {opção1|opção2|opção3} escolhendo uma opção
// aleatoriamente por grupo, do mais interno para o mais externo. Grupos sem
// pipe (ex: {nome}) são deixados intactos — são variáveis de template.
// Chaves desbalanceadas nunca lançam: o texto original é devolvido como está.
export function resolveSpintax(text: string, rand: () => number = Math.random): string {
  let result = text
  for (let guard = 0; guard < 100; guard++) {
    const match = findInnermostGroup(result)
    if (!match) break
    const { start, end, content } = match
    const options = splitTopLevel(content)
    if (options.length <= 1) break
    const chosen = options[Math.floor(rand() * options.length)]
    result = result.slice(0, start) + chosen + result.slice(end)
  }
  return result
}

function findInnermostGroup(text: string): { start: number; end: number; content: string } | null {
  let deepestStart = -1
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') {
      depth++
      deepestStart = i
    } else if (text[i] === '}') {
      if (depth === 0) continue
      depth--
      if (deepestStart !== -1) {
        return { start: deepestStart, end: i + 1, content: text.slice(deepestStart + 1, i) }
      }
    }
  }
  return null
}

function splitTopLevel(content: string): string[] {
  return content.split('|')
}
```

- [ ] **Step 2: Verify it compiles**

Run: `npx tsc --noEmit`
Expected: PASS (no new errors)

- [ ] **Step 3: Commit**

```bash
git add src/lib/spintax.ts
git commit -m "feat(antiban): espelha resolveSpintax no frontend (src/lib)"
```

---

### Task 3: `_shared/cap-jitter.ts` — deterministic daily-cap jitter

**Files:**
- Create: `supabase/functions/_shared/cap-jitter.ts`
- Test: `supabase/functions/_shared/cap-jitter.test.ts`

**Interfaces:**
- Produces: `jitterDailyCap(cap: number, seedKey: string, dateBRT: string): number` — later tasks (Task 5) import this exact signature. Returns `cap` unchanged when `cap` is not finite (e.g. `Infinity` for a mature, uncapped number).

- [ ] **Step 1: Write the failing tests**

```typescript
// supabase/functions/_shared/cap-jitter.test.ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { jitterDailyCap } from './cap-jitter.ts'

Deno.test('jitterDailyCap - determinístico para a mesma chave e data', () => {
  const a = jitterDailyCap(100, 'inst-123', '2026-07-20')
  const b = jitterDailyCap(100, 'inst-123', '2026-07-20')
  assertEquals(a, b)
})

Deno.test('jitterDailyCap - chaves diferentes podem gerar valores diferentes', () => {
  const results = new Set<number>()
  for (let i = 0; i < 20; i++) {
    results.add(jitterDailyCap(100, `inst-${i}`, '2026-07-20'))
  }
  assertEquals(results.size > 1, true)
})

Deno.test('jitterDailyCap - datas diferentes para a mesma chave podem gerar valores diferentes', () => {
  const results = new Set<number>()
  for (let d = 1; d <= 20; d++) {
    const date = `2026-07-${String(d).padStart(2, '0')}`
    results.add(jitterDailyCap(100, 'inst-fixed', date))
  }
  assertEquals(results.size > 1, true)
})

Deno.test('jitterDailyCap - fica dentro de ±10% do valor base', () => {
  for (let i = 0; i < 50; i++) {
    const result = jitterDailyCap(100, `inst-${i}`, '2026-07-20')
    assertEquals(result >= 90 && result <= 110, true)
  }
})

Deno.test('jitterDailyCap - nunca retorna menos que 1', () => {
  const result = jitterDailyCap(1, 'inst-x', '2026-07-20')
  assertEquals(result >= 1, true)
})

Deno.test('jitterDailyCap - valores não finitos (cap ilimitado) passam intactos', () => {
  assertEquals(jitterDailyCap(Infinity, 'inst-x', '2026-07-20'), Infinity)
})

Deno.test('jitterDailyCap - retorna inteiro', () => {
  const result = jitterDailyCap(100, 'inst-x', '2026-07-20')
  assertEquals(Number.isInteger(result), true)
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `deno test supabase/functions/_shared/cap-jitter.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// supabase/functions/_shared/cap-jitter.ts
// Adiciona um jitter determinístico de ±10% ao teto diário de mensagens por
// (instância, dia) — evita que o mesmo número dispare exatamente o mesmo
// volume redondo (ex: sempre 100/dia) todo santo dia, o que é um padrão
// facilmente detectável pelo algoritmo anti-spam do WhatsApp/Meta.
//
// Determinístico via hash FNV-1a de `${seedKey}:${dateBRT}`: invocações
// repetidas do cron/sender no mesmo dia sempre concordam no mesmo teto
// jitterado, sem precisar persistir nada em banco.
function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

export function jitterDailyCap(cap: number, seedKey: string, dateBRT: string): number {
  if (!Number.isFinite(cap)) return cap
  const hash = fnv1aHash(`${seedKey}:${dateBRT}`)
  // Mapeia o hash (uint32) para uma fração em [-0.10, +0.10]
  const unit = hash / 0xffffffff // [0, 1]
  const frac = unit * 0.2 - 0.1 // [-0.10, +0.10]
  return Math.max(1, Math.round(cap * (1 + frac)))
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `deno test supabase/functions/_shared/cap-jitter.test.ts`
Expected: PASS (7/7)

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/cap-jitter.ts supabase/functions/_shared/cap-jitter.test.ts
git commit -m "feat(antiban): adiciona jitterDailyCap para variar tetos diários por chip"
```

---

### Task 4: Wire spintax into both send loops

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts:1` (import), `:801` (multi-instance loop), `:1433` (legacy loop)

**Interfaces:**
- Consumes: `resolveSpintax` from Task 1 (`../_shared/spintax.ts`).

- [ ] **Step 1: Add the import**

In `supabase/functions/send-whatsapp/index.ts`, after the existing imports (line 6):

```typescript
import { isRetryEligible, calcRetryAfter } from '../_shared/retry-policy.ts'
import { resolveSpintax } from '../_shared/spintax.ts'
```

- [ ] **Step 2: Hook into the multi-instance loop (~line 800)**

Find this exact block (multi-instance loop, inside the per-recipient `try`):

```typescript
          if (bodyVariants && bodyVariants.length > 0) {
            variantIdx = winnerVariantIdx !== null
              ? winnerVariantIdx
              : Math.floor(Math.random() * bodyVariants.length)
            rawBody = bodyVariants[variantIdx].body
          }
          const esc = (s: string | null | undefined): string => (s ?? '').replace(/\$/g, '$$$$')
```

Replace with:

```typescript
          if (bodyVariants && bodyVariants.length > 0) {
            variantIdx = winnerVariantIdx !== null
              ? winnerVariantIdx
              : Math.floor(Math.random() * bodyVariants.length)
            rawBody = bodyVariants[variantIdx].body
          }
          rawBody = resolveSpintax(rawBody)
          const esc = (s: string | null | undefined): string => (s ?? '').replace(/\$/g, '$$$$')
```

- [ ] **Step 3: Hook into the legacy loop (~line 1433)**

Find this exact block (legacy loop, inside the per-recipient `try`):

```typescript
      if (bodyVariants && bodyVariants.length > 0) {
        variantIdx = winnerVariantIdx !== null
          ? winnerVariantIdx
          : Math.floor(Math.random() * bodyVariants.length)
        rawBody = bodyVariants[variantIdx].body
      }
      // Escapa $ porque .replace() trata $$, $&, $1 etc. como padrões especiais no replacement
      const esc = (s: string | null | undefined): string => (s ?? '').replace(/\$/g, '$$$$')
```

Replace with:

```typescript
      if (bodyVariants && bodyVariants.length > 0) {
        variantIdx = winnerVariantIdx !== null
          ? winnerVariantIdx
          : Math.floor(Math.random() * bodyVariants.length)
        rawBody = bodyVariants[variantIdx].body
      }
      rawBody = resolveSpintax(rawBody)
      // Escapa $ porque .replace() trata $$, $&, $1 etc. como padrões especiais no replacement
      const esc = (s: string | null | undefined): string => (s ?? '').replace(/\$/g, '$$$$')
```

- [ ] **Step 4: Verify with deno check**

Run: `deno check supabase/functions/send-whatsapp/index.ts`
Expected: same pre-existing error count/categories as before this change (no new category introduced by the import or the two 1-line insertions).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "feat(antiban): resolve spintax nas mensagens antes do envio (ambos os loops)"
```

---

### Task 5: Wire cap-jitter into daily-limit checks (both modes)

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts` (import + 4 hook points)

**Interfaces:**
- Consumes: `jitterDailyCap` from Task 3 (`../_shared/cap-jitter.ts`).

- [ ] **Step 1: Add the import**

After the import added in Task 4:

```typescript
import { resolveSpintax } from '../_shared/spintax.ts'
import { jitterDailyCap } from '../_shared/cap-jitter.ts'
```

- [ ] **Step 2: Legacy mode — jitter `warmup.maxPerDay`**

Find this exact block (~line 356):

```typescript
  const warmup = getWarmupState(instance?.connected_at ?? null)
  // Velocidade efetiva: nunca mais rápida que o teto do warm-up.
  const sendSpeed: SendSpeed = clampSpeed(requestedSpeed, warmup.maxSpeed) as SendSpeed
  const speedCfg = SPEED_CONFIG[sendSpeed] ?? SPEED_CONFIG.medio
```

Replace with:

```typescript
  const warmup = getWarmupState(instance?.connected_at ?? null)
  // Velocidade efetiva: nunca mais rápida que o teto do warm-up.
  const sendSpeed: SendSpeed = clampSpeed(requestedSpeed, warmup.maxSpeed) as SendSpeed
  const speedCfg = SPEED_CONFIG[sendSpeed] ?? SPEED_CONFIG.medio
  // Jitter ±10% no teto diário do warm-up: evita que o mesmo número dispare
  // sempre o mesmo volume redondo todo dia (padrão detectável de anti-spam).
  const jitteredMaxPerDay = Number.isFinite(warmup.maxPerDay)
    ? jitterDailyCap(warmup.maxPerDay, instance?.id ?? campaign_id, today)
    : warmup.maxPerDay
```

Then find (still legacy mode, ~line 383):

```typescript
  const instanceCapHit = Number.isFinite(warmup.maxPerDay) && instanceSentToday >= warmup.maxPerDay
  const campaignLimitHit = campaignDailyLimit !== null && sentToday >= campaignDailyLimit
  const dailyLimit: number | null = (() => {
    const campLimit = campaignDailyLimit ?? Infinity
    const eff = Math.min(campLimit, warmup.maxPerDay)
    return Number.isFinite(eff) ? eff : null
  })()
  // Distingue: o limite que vai bater é o do warm-up? (pra notificação certa)
  const limitIsWarmup = warmup.isWarmup &&
    warmup.maxPerDay <= (campaignDailyLimit ?? Infinity)
```

Replace with:

```typescript
  const instanceCapHit = Number.isFinite(warmup.maxPerDay) && instanceSentToday >= jitteredMaxPerDay
  const campaignLimitHit = campaignDailyLimit !== null && sentToday >= campaignDailyLimit
  const dailyLimit: number | null = (() => {
    const campLimit = campaignDailyLimit ?? Infinity
    const eff = Math.min(campLimit, jitteredMaxPerDay)
    return Number.isFinite(eff) ? eff : null
  })()
  // Distingue: o limite que vai bater é o do warm-up? (pra notificação certa)
  const limitIsWarmup = warmup.isWarmup &&
    jitteredMaxPerDay <= (campaignDailyLimit ?? Infinity)
```

- [ ] **Step 3: Legacy mode — re-check after batch (~line 1703)**

Find this exact block:

```typescript
  // Verificar se atingiu limite diário neste lote
  const hitDailyLimit = (campaignDailyLimit !== null && newSentToday >= campaignDailyLimit)
    || (Number.isFinite(warmup.maxPerDay) && (instanceSentToday + sent) >= warmup.maxPerDay)
```

Replace with:

```typescript
  // Verificar se atingiu limite diário neste lote
  const hitDailyLimit = (campaignDailyLimit !== null && newSentToday >= campaignDailyLimit)
    || (Number.isFinite(warmup.maxPerDay) && (instanceSentToday + sent) >= jitteredMaxPerDay)
```

- [ ] **Step 4: Multi-instance mode — jitter `warmupInst.maxPerDay`**

Find this exact block (~line 559):

```typescript
      // Verificar warmup desta instância (mesmo contrato que modo legado)
      const warmupInst = getWarmupState(instData.connected_at)
```

Replace with:

```typescript
      // Verificar warmup desta instância (mesmo contrato que modo legado)
      const warmupInst = getWarmupState(instData.connected_at)
      const jitteredInstMaxPerDay = Number.isFinite(warmupInst.maxPerDay)
        ? jitterDailyCap(warmupInst.maxPerDay, config.instance_id, today)
        : warmupInst.maxPerDay
```

Then find (~line 584):

```typescript
      const instTotalToday = (instSentThisCampaign ?? 0) + (typeof instSentOthers === 'number' ? instSentOthers : 0)
      const instCapHit = Number.isFinite(warmupInst.maxPerDay) && instTotalToday >= warmupInst.maxPerDay
```

Replace with:

```typescript
      const instTotalToday = (instSentThisCampaign ?? 0) + (typeof instSentOthers === 'number' ? instSentOthers : 0)
      const instCapHit = Number.isFinite(warmupInst.maxPerDay) && instTotalToday >= jitteredInstMaxPerDay
```

Then find (~line 617):

```typescript
      // Claim de recipients para esta instância específica
      const instDailyLimit = Number.isFinite(warmupInst.maxPerDay) ? warmupInst.maxPerDay : null
```

Replace with:

```typescript
      // Claim de recipients para esta instância específica
      const instDailyLimit = Number.isFinite(warmupInst.maxPerDay) ? jitteredInstMaxPerDay : null
```

- [ ] **Step 5: Verify with deno check**

Run: `deno check supabase/functions/send-whatsapp/index.ts`
Expected: same pre-existing error baseline, no new category.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "feat(antiban): aplica jitter de +-10% nos tetos diarios (warmup e por instancia)"
```

---

### Task 6: Global cross-chip cooldown for lead dedup

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts` (2 dedup queries: multi ~672–692, legacy ~1137–1157)

- [ ] **Step 1: Multi-instance dedup query — remove instance filter (except for sequence follow-ups)**

Find this exact block (~line 672):

```typescript
      if (dedupeLeadIds.length > 0) {
        const { data: alreadyContacted } = await supabase
          .from('lead_instance_contacted')
          .select('lead_id')
          .eq('instance_id', config.instance_id)
          .eq('contact_date', today)
          .in('lead_id', dedupeLeadIds)

        const contactedSet = new Set(
          (alreadyContacted ?? []).map(r => r.lead_id as string)
        )

        if (contactedSet.size > 0) {
          const skipIds = claimedWithLeads
            .filter(r => contactedSet.has(r.lead_id))
            .map(r => r.id)

          if (skipIds.length > 0) {
            await supabase.from('campaign_recipients')
              .update({ status: 'pulado', error_msg: 'Lead já contatado hoje nesta instância (deduplicação cross-campanha).', error_kind: 'deduped_today' })
              .in('id', skipIds)
          }
```

Replace with:

```typescript
      if (dedupeLeadIds.length > 0) {
        // Cooldown global: um lead contatado hoje por QUALQUER chip da empresa é
        // pulado — reduz o volume total de contatos "novos" por dia por lead,
        // sinal que pesa no anti-spam do WhatsApp. Exceção: follow-up de
        // sequência (step_id presente) mantém o filtro por instância, pois a
        // sequência já escolheu deliberadamente qual chip usar em cada etapa.
        const dedupQueryMulti = supabase
          .from('lead_instance_contacted')
          .select('lead_id')
          .eq('contact_date', today)
          .in('lead_id', dedupeLeadIds)
        if (step_id) {
          dedupQueryMulti.eq('instance_id', config.instance_id)
        }
        const { data: alreadyContacted } = await dedupQueryMulti

        const contactedSet = new Set(
          (alreadyContacted ?? []).map(r => r.lead_id as string)
        )

        if (contactedSet.size > 0) {
          const skipIds = claimedWithLeads
            .filter(r => contactedSet.has(r.lead_id))
            .map(r => r.id)

          if (skipIds.length > 0) {
            await supabase.from('campaign_recipients')
              .update({
                status: 'pulado',
                error_msg: step_id
                  ? 'Lead já contatado hoje nesta instância (deduplicação cross-campanha).'
                  : 'Lead já contatado hoje por outra instância da empresa (cooldown global anti-ban).',
                error_kind: 'deduped_today',
              })
              .in('id', skipIds)
          }
```

- [ ] **Step 2: Legacy dedup query — remove instance filter (except for sequence follow-ups)**

Find this exact block (~line 1137):

```typescript
  if (legacyInstanceId && legacyClaimedWithLeads.length > 0) {
    const legacyLeadIds = legacyClaimedWithLeads.map(r => r.lead_id)
    const { data: alreadyContactedLegacy } = await supabase
      .from('lead_instance_contacted')
      .select('lead_id')
      .eq('instance_id', legacyInstanceId)
      .eq('contact_date', today)
      .in('lead_id', legacyLeadIds)

    const contactedSetLegacy = new Set(
      (alreadyContactedLegacy ?? []).map(r => r.lead_id as string)
    )

    if (contactedSetLegacy.size > 0) {
      const skipIdsLegacy = legacyClaimedWithLeads
        .filter(r => contactedSetLegacy.has(r.lead_id))
        .map(r => r.id)

      if (skipIdsLegacy.length > 0) {
        await supabase.from('campaign_recipients')
          .update({ status: 'pulado', error_msg: 'Lead já contatado hoje nesta instância (deduplicação cross-campanha).', error_kind: 'deduped_today' })
          .in('id', skipIdsLegacy)
      }
```

Replace with:

```typescript
  if (legacyInstanceId && legacyClaimedWithLeads.length > 0) {
    const legacyLeadIds = legacyClaimedWithLeads.map(r => r.lead_id)
    // Cooldown global (ver comentário equivalente no modo multi-instância acima).
    const dedupQueryLegacy = supabase
      .from('lead_instance_contacted')
      .select('lead_id')
      .eq('contact_date', today)
      .in('lead_id', legacyLeadIds)
    if (step_id) {
      dedupQueryLegacy.eq('instance_id', legacyInstanceId)
    }
    const { data: alreadyContactedLegacy } = await dedupQueryLegacy

    const contactedSetLegacy = new Set(
      (alreadyContactedLegacy ?? []).map(r => r.lead_id as string)
    )

    if (contactedSetLegacy.size > 0) {
      const skipIdsLegacy = legacyClaimedWithLeads
        .filter(r => contactedSetLegacy.has(r.lead_id))
        .map(r => r.id)

      if (skipIdsLegacy.length > 0) {
        await supabase.from('campaign_recipients')
          .update({
            status: 'pulado',
            error_msg: step_id
              ? 'Lead já contatado hoje nesta instância (deduplicação cross-campanha).'
              : 'Lead já contatado hoje por outra instância da empresa (cooldown global anti-ban).',
            error_kind: 'deduped_today',
          })
          .in('id', skipIdsLegacy)
      }
```

- [ ] **Step 3: Verify with deno check**

Run: `deno check supabase/functions/send-whatsapp/index.ts`
Expected: same pre-existing error baseline.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "feat(antiban): cooldown global de lead por dia entre chips da mesma empresa"
```

---

### Task 7: Migration 261 — rest pauses (`sends_since_rest`, `rest_threshold`)

**Files:**
- Create: `supabase/migrations/261_rest_pauses.sql`
- Modify: `supabase/functions/send-whatsapp/index.ts` (helper + 2 hook points)

**Interfaces:**
- Produces: RPC `atomic_increment_sent_today(p_campaign_id uuid, p_delta integer, p_date text)` — same signature as before, now also increments `sends_since_rest`. Produces columns `campaigns.sends_since_rest int`, `campaigns.rest_threshold int`.
- Consumes (in send-whatsapp): a new local helper `maybeScheduleRest(campaign, campaignId)` defined in this task, used by both loops.

- [ ] **Step 1: Write the migration**

```sql
-- supabase/migrations/261_rest_pauses.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- 261: Pausas de descanso automáticas — anti-ban
--
-- A cada 20-30 envios (threshold rolado por campanha), o sender agenda uma
-- pausa de 15-30min via next_batch_at (mecanismo já existente — status
-- continua 'enviando', o cron auto-resume retoma sem mudanças). Simula um
-- padrão de uso mais humano do que um fluxo contínuo e ininterrupto.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS sends_since_rest int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rest_threshold int DEFAULT NULL;

ALTER TABLE public.campaigns
  ALTER COLUMN random_interval SET DEFAULT true;

-- Recria atomic_increment_sent_today (base: migration 164) para também
-- incrementar sends_since_rest a cada chamada — mesma assinatura, mesmo
-- padrão de lock pessimista.
CREATE OR REPLACE FUNCTION public.atomic_increment_sent_today(
  p_campaign_id uuid,
  p_delta       integer,
  p_date        text
)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_current      integer;
  v_current_date text;
  v_new          integer;
BEGIN
  SELECT sent_today, sent_today_date
    INTO v_current, v_current_date
    FROM campaigns
   WHERE id = p_campaign_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  IF v_current_date IS DISTINCT FROM p_date THEN
    v_current := 0;
  END IF;

  v_new := v_current + p_delta;

  UPDATE campaigns
     SET sent_today       = v_new,
         sent_today_date  = p_date,
         sends_since_rest = sends_since_rest + p_delta
   WHERE id = p_campaign_id;

  RETURN v_new;
END;
$$;

REVOKE ALL ON FUNCTION public.atomic_increment_sent_today(uuid, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.atomic_increment_sent_today(uuid, integer, text) FROM authenticated;
REVOKE ALL ON FUNCTION public.atomic_increment_sent_today(uuid, integer, text) FROM anon;
```

- [ ] **Step 2: Add the `maybeScheduleRest` helper**

In `supabase/functions/send-whatsapp/index.ts`, after the `calcNextBatchAt` function (~line 74), add:

```typescript
// Pausa de descanso: a cada 20-30 envios (threshold rolado por campanha na
// primeira vez que é usado), agenda um descanso de 15-30min via
// next_batch_at. Simula um padrão de uso mais humano do que um fluxo
// contínuo e ininterrupto de mensagens o dia inteiro.
// Retorna true se agendou um descanso (o chamador deve parar de processar
// mais lotes nesta invocação).
async function maybeScheduleRest(
  supabase: ReturnType<typeof createClient>,
  campaignId: string,
  sendsSinceRest: number,
  restThreshold: number | null,
): Promise<boolean> {
  const threshold = restThreshold ?? (20 + Math.floor(Math.random() * 11)) // 20-30
  if (sendsSinceRest < threshold) {
    if (restThreshold === null) {
      // Primeira vez: persiste o threshold rolado para não recalcular diferente a cada invocação
      await supabase.from('campaigns').update({ rest_threshold: threshold }).eq('id', campaignId)
    }
    return false
  }
  const restMs = (15 + Math.floor(Math.random() * 16)) * 60_000 // 15-30 min
  const nextAt = new Date(Date.now() + restMs)
  await supabase.from('campaigns').update({
    next_batch_at: nextAt.toISOString(),
    sends_since_rest: 0,
    rest_threshold: null, // re-rola no próximo ciclo
  }).eq('id', campaignId)
  return true
}
```

- [ ] **Step 3: Hook into the multi-instance scheduling branch (~line 1081)**

Find this exact block:

```typescript
    } else if ((activeConfigCount ?? 0) > 0) {
      // Ainda há instâncias ativas e leads pendentes — agendar próximo lote
      if (speedCfg.baseMs > LONG_DELAY_THRESHOLD_MS) {
```

Replace with:

```typescript
    } else if ((activeConfigCount ?? 0) > 0) {
      // Ainda há instâncias ativas e leads pendentes — agendar próximo lote
      const { data: restCampaignMulti } = await supabase
        .from('campaigns')
        .select('sends_since_rest, rest_threshold')
        .eq('id', campaign_id)
        .single()
      const tookRestMulti = restCampaignMulti
        ? await maybeScheduleRest(supabase, campaign_id, restCampaignMulti.sends_since_rest ?? 0, restCampaignMulti.rest_threshold ?? null)
        : false
      if (tookRestMulti) {
        console.log('[send-whatsapp/multi] pausa de descanso agendada')
      } else if (speedCfg.baseMs > LONG_DELAY_THRESHOLD_MS) {
```

The rest of that `if/else` body (the existing `nextAt`/`scheduleNextBatch` logic) stays exactly as-is beneath the new `else if` — no further edits needed there; it is now reached only when a rest pause was NOT scheduled.

- [ ] **Step 4: Hook into the legacy scheduling branch (~line 1726)**

Find this exact block (the `else` arm of the `if (hitDailyLimit)` check):

```typescript
    } else {
      // Mais mensagens para enviar → encadear próxima invocação.
      // Budget breakdown for lento + randomInterval=true (worst case):
```

Replace with:

```typescript
    } else if (await (async () => {
      const { data: restCampaignLegacy } = await supabase
        .from('campaigns')
        .select('sends_since_rest, rest_threshold')
        .eq('id', campaign_id)
        .single()
      return restCampaignLegacy
        ? maybeScheduleRest(supabase, campaign_id, restCampaignLegacy.sends_since_rest ?? 0, restCampaignLegacy.rest_threshold ?? null)
        : false
    })()) {
      console.log('[send-whatsapp] pausa de descanso agendada')
    } else {
      // Mais mensagens para enviar → encadear próxima invocação.
      // Budget breakdown for lento + randomInterval=true (worst case):
```

- [ ] **Step 5: Verify with deno check**

Run: `deno check supabase/functions/send-whatsapp/index.ts`
Expected: same pre-existing error baseline.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/261_rest_pauses.sql supabase/functions/send-whatsapp/index.ts
git commit -m "feat(antiban): pausas de descanso automaticas a cada 20-30 envios (migration 261)"
```

---

### Task 8: Migration 262 — engagement sentinel (`replied_at`, `no_engagement`)

**Files:**
- Create: `supabase/migrations/262_engagement_sentinel.sql`
- Modify: `supabase/functions/whatsapp-webhook/index.ts` (persist `replied_at`)
- Modify: `supabase/functions/send-whatsapp/index.ts` (sentinel check, shared before mode dispatch)

**Interfaces:**
- Produces: column `campaign_recipients.replied_at timestamptz`, column `campaigns.sentinel_baseline_sent int`, `pause_reason` value `'no_engagement'`, RPC `resume_campaign(p_id uuid)` (same signature, now re-arms the sentinel baseline).

- [ ] **Step 1: Write the migration**

```sql
-- supabase/migrations/262_engagement_sentinel.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- 262: Sentinela de engajamento — anti-ban
--
-- Se uma campanha envia 30+ mensagens sem NENHUMA resposta, isso é um sinal
-- forte de que o número está sendo silenciosamente restringido ("shadow
-- ban") pelo algoritmo do WhatsApp/Meta — continuar disparando só piora.
-- O sender pausa a campanha com pause_reason='no_engagement' e notifica.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.campaign_recipients
  ADD COLUMN IF NOT EXISTS replied_at timestamptz DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_campaign_recipients_replied_at
  ON public.campaign_recipients (campaign_id)
  WHERE replied_at IS NOT NULL;

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS sentinel_baseline_sent int NOT NULL DEFAULT 0;

-- Recria o CHECK de pause_reason incluindo 'no_engagement'. Localiza o
-- constraint dinamicamente (nunca por nome fixo — o nome real nunca foi
-- confirmado contra o banco em produção).
DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT con.conname INTO v_conname
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  WHERE rel.relname = 'campaigns'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) ILIKE '%pause_reason%';
  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.campaigns DROP CONSTRAINT %I', v_conname);
  END IF;
END $$;

ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_pause_reason_check
  CHECK (pause_reason IS NULL OR pause_reason IN ('user', 'daily_limit', 'rate_limit', 'error', 'no_engagement'));

-- Recria resume_campaign (base: migration 239) — ao retomar de
-- 'no_engagement', re-arma a janela do sentinela (sentinel_baseline_sent =
-- sent_count atual), para que a próxima checagem só conte envios NOVOS a
-- partir da retomada, não os que já causaram a pausa.
CREATE OR REPLACE FUNCTION public.resume_campaign(p_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status       text;
  v_pause_reason text;
  v_sent_count   int;
BEGIN
  SELECT status, pause_reason, sent_count INTO v_status, v_pause_reason, v_sent_count
  FROM public.campaigns
  WHERE id = p_id AND org_id = public.my_org_id();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campanha não encontrada';
  END IF;

  IF v_status != 'pausada' THEN
    RAISE EXCEPTION 'Campanha não está pausada (status atual: %)', v_status;
  END IF;

  UPDATE public.campaign_steps
  SET status = 'pending', started_at = NULL
  WHERE campaign_id = p_id AND status = 'running';

  UPDATE public.campaigns
  SET status              = 'enviando',
      pause_reason        = NULL,
      next_batch_at       = NULL,
      next_batch_step_id  = NULL,
      sentinel_baseline_sent = CASE WHEN v_pause_reason = 'no_engagement' THEN v_sent_count ELSE sentinel_baseline_sent END
  WHERE id = p_id;

  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.resume_campaign(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.resume_campaign(uuid) TO authenticated;
```

- [ ] **Step 2: Persist `replied_at` in the webhook**

In `supabase/functions/whatsapp-webhook/index.ts`, extend the `select` on both recipient-attribution queries (~line 278 and ~line 289) to include `id`. Find:

```typescript
    const { data: lastRecipientSimple } = await supabase
      .from('campaign_recipients')
      .select('sent_at, campaign_id, campaigns!inner(id, campaign_type, whatsapp_instance_id)')
```

Replace with:

```typescript
    const { data: lastRecipientSimple } = await supabase
      .from('campaign_recipients')
      .select('id, sent_at, campaign_id, campaigns!inner(id, campaign_type, whatsapp_instance_id)')
```

Find:

```typescript
    const { data: lastRecipientStep } = await supabase
      .from('campaign_recipients')
      .select('sent_at, campaign_id, campaigns!inner(id, campaign_type), campaign_steps!inner(whatsapp_instance_id)')
```

Replace with:

```typescript
    const { data: lastRecipientStep } = await supabase
      .from('campaign_recipients')
      .select('id, sent_at, campaign_id, campaigns!inner(id, campaign_type), campaign_steps!inner(whatsapp_instance_id)')
```

Update the two type aliases just below (~line 301):

```typescript
    type RecipientSimple = { sent_at?: string; campaign_id?: string; campaigns?: { id?: string; campaign_type?: string } } | null
    type RecipientStep   = { sent_at?: string; campaign_id?: string; campaigns?: { id?: string; campaign_type?: string } } | null
```

Replace with:

```typescript
    type RecipientSimple = { id?: string; sent_at?: string; campaign_id?: string; campaigns?: { id?: string; campaign_type?: string } } | null
    type RecipientStep   = { id?: string; sent_at?: string; campaign_id?: string; campaigns?: { id?: string; campaign_type?: string } } | null
```

Then find this exact block (~line 303, right after `lastRecipient` is resolved and BEFORE the marketing early-continue check):

```typescript
    const sentAtSimple = (lastRecipientSimple as RecipientSimple)?.sent_at ?? ''
    const sentAtStep   = (lastRecipientStep   as RecipientStep)?.sent_at   ?? ''
    const lastRecipient = sentAtSimple >= sentAtStep ? lastRecipientSimple : lastRecipientStep

    const isMarketingCampaign =
```

Replace with:

```typescript
    const sentAtSimple = (lastRecipientSimple as RecipientSimple)?.sent_at ?? ''
    const sentAtStep   = (lastRecipientStep   as RecipientStep)?.sent_at   ?? ''
    const lastRecipient = sentAtSimple >= sentAtStep ? lastRecipientSimple : lastRecipientStep

    // Sentinela de engajamento (A5): grava replied_at no recipient
    // correspondente à resposta do lead — feito ANTES do early-continue de
    // campanhas 'marketing' logo abaixo, pois são exatamente essas campanhas
    // de disparo em massa que a sentinela protege contra shadow-ban.
    const recipientId = (lastRecipient as { id?: string } | null)?.id ?? null
    if (recipientId) {
      supabase
        .from('campaign_recipients')
        .update({ replied_at: new Date().toISOString() })
        .eq('id', recipientId)
        .is('replied_at', null)
        .then()
        .catch(() => {})
    }

    const isMarketingCampaign =
```

- [ ] **Step 3: Sentinel check in send-whatsapp (shared, before mode dispatch)**

In `supabase/functions/send-whatsapp/index.ts`, find this exact block (~line 469, right after the daily-limit pause branch and before the batch-size computation):

```typescript
  // Tamanho do lote: respeita velocidade e saldo diário restante
  const remainingToday = dailyLimit !== null ? dailyLimit - sentToday : Infinity
```

Replace with:

```typescript
  // Sentinela de engajamento (A5): se a campanha já enviou 30+ mensagens desde
  // a última vez que a janela foi armada e nenhuma teve resposta, isso é um
  // sinal forte de shadow-ban — pausa em vez de continuar queimando o número.
  const { data: sentinelCampaign } = await supabase
    .from('campaigns')
    .select('sent_count, sentinel_baseline_sent')
    .eq('id', campaign_id)
    .single()
  const sentSinceBaseline = (sentinelCampaign?.sent_count ?? 0) - (sentinelCampaign?.sentinel_baseline_sent ?? 0)
  if (sentSinceBaseline >= 30) {
    const { count: replyCount } = await supabase
      .from('campaign_recipients')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaign_id)
      .not('replied_at', 'is', null)
    if (!replyCount || replyCount === 0) {
      await supabase.from('campaigns').update({ status: 'pausada', pause_reason: 'no_engagement' }).eq('id', campaign_id)
      await supabase.from('notifications').insert({
        org_id: campaign.org_id,
        title: `Campanha "${campaign.name}" pausada — nenhuma resposta em ${sentSinceBaseline} mensagens`,
        body: `Taxa de resposta zero é um sinal forte de restrição silenciosa (shadow-ban) pelo WhatsApp/Meta. Revise a mensagem e a lista de leads antes de usar "Retomar".`,
        type: 'warning',
        link: `/campaigns/${campaign_id}`,
      })
      return new Response(JSON.stringify({ sent: 0, message: 'Paused — no engagement detected', paused: true }), {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      })
    }
  }

  // Tamanho do lote: respeita velocidade e saldo diário restante
  const remainingToday = dailyLimit !== null ? dailyLimit - sentToday : Infinity
```

- [ ] **Step 4: Verify with deno check**

Run: `deno check supabase/functions/whatsapp-webhook/index.ts supabase/functions/send-whatsapp/index.ts`
Expected: same pre-existing error baseline.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/262_engagement_sentinel.sql supabase/functions/whatsapp-webhook/index.ts supabase/functions/send-whatsapp/index.ts
git commit -m "feat(antiban): sentinela de engajamento - pausa apos 30+ envios sem resposta (migration 262)"
```

---

### Task 9: Mark incoming messages as read

**Files:**
- Modify: `supabase/functions/whatsapp-webhook/index.ts` (best-effort mark-as-read after inbound message persists)

- [ ] **Step 1: Add the mark-as-read call**

Find this exact block (~line 338):

```typescript
    // Salva mensagem inbound ANTES de chamar trigger-processor para que
    // ai_qualify_lead já encontre a mensagem ao buscar o histórico da conversa.
    const { error: inErr } = await supabase.from('whatsapp_messages').insert({
      org_id,
      instance_id: instanceId,
      lead_id: leadId,
      phone,
      direction: 'inbound',
      body,
      external_id: externalId,
      status: 'delivered',
      sent_at: inboundSentAt,
    })
    if (inErr) {
      console.error('[whatsapp-webhook] falha ao salvar mensagem inbound — abortando trigger:', inErr.message)
      continue // Não disparar automações sem mensagem no histórico
    }
```

Replace with:

```typescript
    // Salva mensagem inbound ANTES de chamar trigger-processor para que
    // ai_qualify_lead já encontre a mensagem ao buscar o histórico da conversa.
    const { error: inErr } = await supabase.from('whatsapp_messages').insert({
      org_id,
      instance_id: instanceId,
      lead_id: leadId,
      phone,
      direction: 'inbound',
      body,
      external_id: externalId,
      status: 'delivered',
      sent_at: inboundSentAt,
    })
    if (inErr) {
      console.error('[whatsapp-webhook] falha ao salvar mensagem inbound — abortando trigger:', inErr.message)
      continue // Não disparar automações sem mensagem no histórico
    }

    // Marca a mensagem como lida na Evolution API com um delay aleatório
    // (2-8s) para simular tempo humano de leitura — sinal de conta ativa e
    // engajada, em vez de silêncio total do lado do número. Best-effort:
    // só quando temos o id real da Evolution (rawExternalId) — o fallback
    // SHA-256 usado para dedup nunca é um id reconhecido pela Evolution.
    // Fire-and-forget: uma falha aqui nunca deve interromper o processamento
    // do webhook.
    if (rawExternalId) {
      const remoteJid = msg.key?.remoteJid ?? ''
      const readDelayMs = 2000 + Math.floor(Math.random() * 6000)
      ;(async () => {
        await new Promise(r => setTimeout(r, readDelayMs))
        try {
          await fetch(`${EVO_URL}/chat/markMessageAsRead/${instanceName}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
            body: JSON.stringify({
              read_messages: [{ remoteJid, fromMe: false, id: rawExternalId }],
            }),
            signal: AbortSignal.timeout(10_000),
          })
        } catch {
          // Best-effort — nunca deve afetar o processamento do webhook
        }
      })().catch(() => {})
    }
```

- [ ] **Step 2: Verify with deno check**

Run: `deno check supabase/functions/whatsapp-webhook/index.ts`
Expected: same pre-existing error baseline.

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/whatsapp-webhook/index.ts
git commit -m "feat(antiban): marca mensagens recebidas como lidas com delay humano"
```

---

### Task 10: Work-hour start jitter

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts` (`calcNextWorkStart` + call site)

- [ ] **Step 1: Add a jittered offset to `calcNextWorkStart`**

Find this exact block (~line 78):

```typescript
// Calcula o próximo início de horário comercial em UTC para agendamento via next_batch_at.
// BRT é UTC-3, então sh:sm BRT = (sh+3):sm UTC no mesmo dia BRT.
function calcNextWorkStart(start: string): Date {
  const [sh, sm] = start.split(':').map(Number)
  const brtMs = Date.now() - 3 * 60 * 60 * 1000
  const brt = new Date(brtMs)
  const currentMinutes = brt.getUTCHours() * 60 + brt.getUTCMinutes()
  const startMinutes = sh * 60 + (sm || 0)
  // Se já passou do início do trabalho hoje (ou é exatamente durante), agenda pra amanhã
  const dayOffset = currentMinutes < startMinutes ? 0 : 1
  return new Date(Date.UTC(
    brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate() + dayOffset,
    sh + 3, sm || 0, 0, 0,
  ))
}
```

Replace with:

```typescript
// Calcula o próximo início de horário comercial em UTC para agendamento via next_batch_at.
// BRT é UTC-3, então sh:sm BRT = (sh+3):sm UTC no mesmo dia BRT.
// Jitter de 0-20min determinístico por (chave, dia): a campanha não começa
// todo santo dia exatamente no minuto 0 do horário comercial — outro padrão
// redondo e facilmente detectável.
function calcNextWorkStart(start: string, jitterSeedKey?: string): Date {
  const [sh, sm] = start.split(':').map(Number)
  const brtMs = Date.now() - 3 * 60 * 60 * 1000
  const brt = new Date(brtMs)
  const currentMinutes = brt.getUTCHours() * 60 + brt.getUTCMinutes()
  const startMinutes = sh * 60 + (sm || 0)
  // Se já passou do início do trabalho hoje (ou é exatamente durante), agenda pra amanhã
  const dayOffset = currentMinutes < startMinutes ? 0 : 1
  const dateKey = new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate() + dayOffset))
    .toISOString().slice(0, 10)
  const jitterMinutes = jitterSeedKey ? jitterMinutesForDay(jitterSeedKey, dateKey) : 0
  const totalMinutes = (sm || 0) + jitterMinutes
  return new Date(Date.UTC(
    brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate() + dayOffset,
    sh + 3, totalMinutes, 0, 0,
  ))
}

// Offset determinístico de 0-20min por (chave, dia) — mesma técnica de hash
// do cap-jitter, mas mapeando para minutos em vez de fração de teto.
function jitterMinutesForDay(seedKey: string, dateKey: string): number {
  let hash = 0x811c9dc5
  const input = `worktime:${seedKey}:${dateKey}`
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  const unit = (hash >>> 0) / 0xffffffff
  return Math.floor(unit * 21) // 0-20
}
```

- [ ] **Step 2: Pass the campaign id as the jitter seed at the call site**

Find this exact block (~line 430):

```typescript
  // Verificar horário de funcionamento
  if (!isWithinWorkHours(workStart, workEnd)) {
    // Fora do horário — agenda next_batch_at para o início do próximo período comercial.
    // Sem isso, uma campanha disparada fora do horário ficaria presa em 'rascunho':
    // o cron next_batch só retoma status='enviando' com next_batch_at definido.
    const nextWorkAt = calcNextWorkStart(workStart ?? DEFAULT_WORK_START)
```

Replace with:

```typescript
  // Verificar horário de funcionamento
  if (!isWithinWorkHours(workStart, workEnd)) {
    // Fora do horário — agenda next_batch_at para o início do próximo período comercial.
    // Sem isso, uma campanha disparada fora do horário ficaria presa em 'rascunho':
    // o cron next_batch só retoma status='enviando' com next_batch_at definido.
    const nextWorkAt = calcNextWorkStart(workStart ?? DEFAULT_WORK_START, campaign_id)
```

- [ ] **Step 3: Verify with deno check**

Run: `deno check supabase/functions/send-whatsapp/index.ts`
Expected: same pre-existing error baseline.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "feat(antiban): jitter de 0-20min no inicio da janela de horario comercial"
```

---

### Task 11: Migration 263 — reply-rate signal in chip health score

**Files:**
- Create: `supabase/migrations/263_health_reply_rate.sql`

**Interfaces:**
- Produces: extended `get_instance_health(p_instance_id uuid)` return shape — adds `reply_rate_pct: numeric | null` alongside all existing fields (fully backward-compatible additive change; `InstanceHealthBadge.tsx`'s `HealthData` interface is extended in the frontend plan, not here).

- [ ] **Step 1: Write the migration**

```sql
-- supabase/migrations/263_health_reply_rate.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- 263: Taxa de resposta no score de saúde do chip
--
-- Estende get_instance_health (base: migration 179) com reply_rate_pct —
-- percentual de mensagens enviadas nos últimos 7 dias por esta instância que
-- receberam resposta (via campaign_recipients.replied_at, migration 262).
-- Taxa de resposta baixa é o sinal mais direto de shadow-ban: o número
-- pode estar entregando normalmente do lado do WhatsApp mas sendo filtrado
-- silenciosamente no dispositivo do destinatário.
-- Retrocompatível: retorna todos os campos anteriores + reply_rate_pct.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.get_instance_health(
  p_instance_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org                  uuid;
  v_status               text;
  v_connected_at         timestamptz;
  v_warmup_day           int;
  v_warmup_max           int;
  v_daily_sent           int;
  v_effective_max        int;
  v_max_failures         int;
  v_has_error            boolean;
  v_util_pct             numeric;
  v_score                int := 100;
  v_active_days_7d       int := 0;
  v_recently_reconnected boolean := false;
  v_sent_7d              int := 0;
  v_replied_7d           int := 0;
  v_reply_rate_pct       numeric := NULL;
BEGIN
  SELECT org_id INTO v_org FROM profiles WHERE id = auth.uid();

  SELECT status, connected_at
  INTO v_status, v_connected_at
  FROM whatsapp_instances
  WHERE id = p_instance_id AND org_id = v_org;

  IF NOT FOUND THEN RETURN NULL; END IF;

  IF v_status != 'connected' THEN
    RETURN jsonb_build_object(
      'score',                    0,
      'status',                   v_status,
      'warmup_day',               NULL,
      'daily_sent',               0,
      'daily_max',                0,
      'max_consecutive_failures', 0,
      'has_error_campaign',       false,
      'utilization_pct',          0,
      'active_days_7d',           0,
      'recently_reconnected',     false,
      'reply_rate_pct',           NULL
    );
  END IF;

  v_warmup_day := GREATEST(1,
    (EXTRACT(epoch FROM (now() - v_connected_at)) / 86400)::int + 1
  );

  v_recently_reconnected := (
    v_connected_at IS NOT NULL AND
    v_connected_at > now() - INTERVAL '2 hours'
  );

  v_warmup_max := CASE
    WHEN v_warmup_day = 1        THEN 15
    WHEN v_warmup_day = 2        THEN 25
    WHEN v_warmup_day IN (3, 4)  THEN 50
    WHEN v_warmup_day IN (5, 6)  THEN 80
    WHEN v_warmup_day IN (7, 8)  THEN 150
    WHEN v_warmup_day IN (9, 10) THEN 250
    ELSE 1000
  END;

  SELECT COALESCE(SUM(
    CASE WHEN sent_today_date = CURRENT_DATE THEN sent_today ELSE 0 END
  ), 0)
  INTO v_daily_sent
  FROM campaigns
  WHERE whatsapp_instance_id = p_instance_id
    AND org_id = v_org
    AND status IN ('enviando', 'pausada', 'concluida');

  v_effective_max := v_warmup_max;

  SELECT
    COALESCE(MAX(consecutive_failures), 0),
    COALESCE(BOOL_OR(pause_reason = 'error'), false)
  INTO v_max_failures, v_has_error
  FROM campaigns
  WHERE whatsapp_instance_id = p_instance_id
    AND org_id = v_org
    AND status IN ('enviando', 'pausada');

  SELECT COUNT(DISTINCT DATE(cr.sent_at AT TIME ZONE 'America/Sao_Paulo'))::int
  INTO v_active_days_7d
  FROM campaign_recipients cr
  JOIN campaigns c ON c.id = cr.campaign_id
  WHERE c.whatsapp_instance_id = p_instance_id
    AND c.org_id = v_org
    AND cr.status = 'enviado'
    AND cr.sent_at >= (CURRENT_TIMESTAMP - INTERVAL '7 days');

  -- Taxa de resposta nos últimos 7 dias (novo — migration 263)
  SELECT
    COUNT(*) FILTER (WHERE cr.status = 'enviado'),
    COUNT(*) FILTER (WHERE cr.replied_at IS NOT NULL)
  INTO v_sent_7d, v_replied_7d
  FROM campaign_recipients cr
  JOIN campaigns c ON c.id = cr.campaign_id
  WHERE c.whatsapp_instance_id = p_instance_id
    AND c.org_id = v_org
    AND cr.sent_at >= (CURRENT_TIMESTAMP - INTERVAL '7 days');

  IF v_sent_7d >= 10 THEN
    v_reply_rate_pct := ROUND(v_replied_7d::numeric / v_sent_7d * 100, 1);
  END IF;

  v_util_pct := CASE
    WHEN v_effective_max > 0
    THEN ROUND(v_daily_sent::numeric / v_effective_max * 100, 1)
    ELSE 0
  END;

  IF v_warmup_day <= 3 THEN
    IF    v_util_pct > 80 THEN v_score := v_score - 20;
    ELSIF v_util_pct > 50 THEN v_score := v_score - 10;
    END IF;
  END IF;

  IF    v_util_pct > 90 THEN v_score := v_score - 20;
  ELSIF v_util_pct > 70 THEN v_score := v_score - 10;
  END IF;

  v_score := v_score - LEAST(v_max_failures * 8, 40);

  IF v_has_error THEN v_score := v_score - 40; END IF;

  IF v_active_days_7d >= 5 THEN
    v_score := v_score - LEAST((v_active_days_7d - 4) * 10, 30);
  END IF;

  -- Penalidade por taxa de resposta muito baixa (só considera com volume
  -- mínimo de 10 envios para não penalizar por amostra pequena/ruidosa).
  IF v_reply_rate_pct IS NOT NULL THEN
    IF    v_reply_rate_pct < 2  THEN v_score := v_score - 25;
    ELSIF v_reply_rate_pct < 5  THEN v_score := v_score - 10;
    END IF;
  END IF;

  v_score := GREATEST(0, LEAST(100, v_score));

  RETURN jsonb_build_object(
    'score',                    v_score,
    'status',                   v_status,
    'warmup_day',               v_warmup_day,
    'daily_sent',               v_daily_sent,
    'daily_max',                v_effective_max,
    'max_consecutive_failures', v_max_failures,
    'has_error_campaign',       v_has_error,
    'utilization_pct',          v_util_pct,
    'active_days_7d',           v_active_days_7d,
    'recently_reconnected',     v_recently_reconnected,
    'reply_rate_pct',           v_reply_rate_pct
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_instance_health FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_instance_health TO authenticated;
```

- [ ] **Step 2: Commit**

```bash
git add supabase/migrations/263_health_reply_rate.sql
git commit -m "feat(antiban): taxa de resposta 7d no score de saude do chip (migration 263)"
```

---

### Task 12: Deploy (guided, manual via SSH)

**Files:** none (operational task)

This project has no CI/CD — every deploy is manual via SSH per the established runbook. Do NOT attempt to script this; walk through it interactively with the user.

- [ ] **Step 1: Backup**

Confirm a database backup exists/is taken before running new migrations (per this project's standing deploy discipline).

- [ ] **Step 2: Run migrations in order**

Apply `261_rest_pauses.sql`, `262_engagement_sentinel.sql`, `263_health_reply_rate.sql` against the production database, in that exact order (263 depends on 262's `replied_at` column existing).

- [ ] **Step 3: Deploy Edge Functions**

Deploy the updated `send-whatsapp`, `whatsapp-webhook` functions and the new `_shared/spintax.ts`, `_shared/cap-jitter.ts` files via SSH (container restart per the existing runbook).

- [ ] **Step 4: Smoke test**

- Confirm both functions respond with a clean 401 for unauthenticated requests (no import errors in logs).
- Tail logs briefly for import/syntax errors after restart.

- [ ] **Step 5: Do NOT trigger a real campaign send**

Per this project's standing rule for this session: do not fire a real WhatsApp campaign to real leads to validate this. The send-loop mechanics (spintax, jitter, dedup, rest pauses, sentinel) are validated by unit tests + code review; a real supervised send is left to the user's own discretion, separately from this plan.

- [ ] **Step 6: Report back**

Summarize what was deployed and any log anomalies observed, before moving to the frontend/legal plan.
