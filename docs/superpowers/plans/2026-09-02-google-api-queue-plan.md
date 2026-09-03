# Fila/Trabalhador para Chamadas à API do Google — Fase 1 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Centralizar toda chamada real à API do Google (Places Text Search + Geocoding) numa fila com trabalhador dedicado, pra que múltiplas orgs buscando leads/varrendo o Radar ao mesmo tempo nunca disputem a mesma rajada que causou um 403 intermitente em produção hoje — sem mudar o contrato externo de `collect-leads`.

**Architecture:** `collect-leads` para de chamar o Google direto — em vez disso, insere um pedido em `google_api_request_queue` e espera (poll) o resultado aparecer. Uma Edge Function nova, `process-google-api-queue`, captura pedidos pendentes atomicamente (`FOR UPDATE SKIP LOCKED`, mesmo padrão de `claim_pending_flow_runs`), fala com o Google respeitando um ritmo global via `check_rate_limit()` (já em produção), grava o resultado de volta, e se reagenda sozinha (mesmo padrão de auto-encadeamento de `send-whatsapp`) enquanto houver fila — com um heartbeat de `pg_cron` a cada minuto como rede de segurança.

**Tech Stack:** Postgres (self-hosted Supabase) + `pg_cron` + `pg_net` + Deno Edge Functions. Sem CI/CD — deploy manual via SSH.

**Spec de referência:** `docs/superpowers/specs/2026-09-02-google-api-queue-design.md` (leia antes de implementar — contexto completo do achado que motivou isso).

---

## Antes de começar — arquivos de referência que os padrões abaixo copiam

Estes arquivos JÁ EXISTEM em produção e são a base dos padrões usados nesta plano — qualquer subagente deve poder implementar as tarefas abaixo só com o código completo já incluído em cada tarefa, mas se algo parecer ambíguo, estes são os originais:

- `supabase/migrations/391_claim_pending_flow_runs.sql` — padrão de captura atômica `FOR UPDATE SKIP LOCKED`.
- `supabase/migrations/226_flow_cron_resume.sql` — padrão de cron heartbeat com `net.http_post` via `vault.decrypted_secrets`.
- `supabase/migrations/118_rate_limit_cleanup_cron.sql` — padrão de cron de limpeza simples.
- `supabase/migrations/116_form_submit_rate_limit.sql` — `check_rate_limit(p_key, p_max, p_window_seconds)`, já em produção, reaproveitada aqui sem migration nova.
- `supabase/functions/send-whatsapp/index.ts` (função `scheduleNextBatch`, por volta da linha 251) — padrão de auto-encadeamento via HTTP (deve ser `await`ado antes do handler responder, porque o isolate é destruído logo após a resposta).
- `supabase/functions/flow-processor/index.ts` (linhas 186-202) — padrão de autenticação por `x-internal-token`.
- `supabase/functions/_shared/warmup.test.ts` — estilo de teste Deno pra função pura extraída.

---

### Task 1: Migration — tabela da fila + captura atômica + crons

**Files:**
- Create: `supabase/migrations/460_google_api_request_queue.sql`

**Responsável:** Controller (não subagente) — envolve dry-run via SSH em produção, mesmo padrão já usado nas migrations anteriores desta sessão.

- [ ] **Passo 1: Escrever a migration**

```sql
-- Migration 460 — Fila/trabalhador para chamadas à API do Google (Places New
-- Text Search + Geocoding), Fase 1 do design de resiliência multi-tenant.
--
-- Achado real em produção (2026-09-02): a Places API (New) devolve, de forma
-- intermitente (~5% das chamadas em rajada, medido ao vivo repetindo a mesma
-- chamada 20x sem pausa), um 403 PERMISSION_DENIED genérico que não é
-- bloqueio real — a mesma chamada, minutos depois, funciona normalmente (não
-- é API antiga, não é billing, não é chave inválida, não é cota diária/por-
-- minuto esgotada — uso real medido em 1-2% dos tetos visíveis no Console).
-- Cada busca de usuário dispara até ~15-30 chamadas em sequência rápida
-- (expansão automática de região + paginação), e sendo um SaaS multi-tenant,
-- múltiplas orgs podem disparar isso ao mesmo tempo sem nenhuma coordenação
-- entre elas hoje.
--
-- Fix: centraliza toda chamada real ao Google (search_text + geocode) numa
-- fila, processada por um único trabalhador que espaça as chamadas reais —
-- nunca mais rajadas descoordenadas de múltiplas orgs ao mesmo tempo. Reusa
-- padrões já provados em produção: captura atômica FOR UPDATE SKIP LOCKED
-- (claim_pending_flow_runs, migration 391), cron heartbeat via Vault
-- (resume-delayed-flows, migration 226), rate limiter atômico já existente
-- (check_rate_limit, migration 116 — sem precisar de migration nova pra ele).
--
-- Ver docs/superpowers/specs/2026-09-02-google-api-queue-design.md.

create table public.google_api_request_queue (
  id uuid primary key default gen_random_uuid(),
  request_type text not null check (request_type in ('search_text', 'geocode')),
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'processing', 'done', 'failed')),
  priority smallint not null default 0,
  attempts int not null default 0,
  max_attempts int not null default 3,
  next_attempt_at timestamptz,
  result jsonb,
  error text,
  org_id uuid,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  completed_at timestamptz
);

create index google_api_request_queue_claim_idx
  on public.google_api_request_queue (status, priority desc, created_at)
  where status = 'pending';

alter table public.google_api_request_queue enable row level security;
revoke all on public.google_api_request_queue from anon, authenticated, public;
grant all on public.google_api_request_queue to service_role;

-- Captura atômica — mesmo padrão de claim_pending_flow_runs (migration 391).
-- Filtra também next_attempt_at pra respeitar o backoff de retries que
-- voltaram pra 'pending' em vez de irem direto pra 'failed'.
create or replace function public.claim_google_api_requests(p_batch_size int default 10)
returns setof public.google_api_request_queue
language sql
security definer
set search_path = public
as $$
  update public.google_api_request_queue
  set status = 'processing', claimed_at = now()
  where id in (
    select id from public.google_api_request_queue
    where status = 'pending'
      and (next_attempt_at is null or next_attempt_at <= now())
    order by priority desc, created_at asc
    limit p_batch_size
    for update skip locked
  )
  returning *;
$$;

revoke all on function public.claim_google_api_requests(int) from public;
grant execute on function public.claim_google_api_requests(int) to service_role;

-- Limpeza: linhas concluídas/falhadas há mais de 7 dias não precisam ficar
-- (mesmo padrão de retenção de dizpara-rate-limit-cleanup, migration 118).
select cron.schedule(
  'dizpara-google-api-queue-cleanup',
  '0 4 * * *',
  $$ delete from public.google_api_request_queue where status in ('done', 'failed') and completed_at < now() - interval '7 days'; $$
);

-- Heartbeat: rede de segurança a cada 1 minuto, caso a cadeia de
-- auto-reagendamento do trabalhador pare por qualquer motivo e sobrem linhas
-- pendentes sem ninguém processando (mesmo padrão de resume-delayed-flows,
-- migration 226).
select cron.schedule(
  'dizpara-google-api-queue-heartbeat',
  '* * * * *',
  $cron$
  with cfg as (
    select
      (select decrypted_secret from vault.decrypted_secrets where name = 'storage_supabase_url' limit 1) as url,
      (select decrypted_secret from vault.decrypted_secrets where name = 'internal_function_token' limit 1) as token
  )
  select net.http_post(
    url := cfg.url || '/functions/v1/process-google-api-queue',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Internal-Token', cfg.token)
  )
  from cfg
  where cfg.url is not null
    and cfg.token is not null
    and exists (
      select 1 from public.google_api_request_queue where status = 'pending'
    )
  $cron$
);
```

- [ ] **Passo 2: Dry-run via SSH (BEGIN/ROLLBACK)**

Usar o script `ssh_exec.py` já existente no scratchpad da sessão (ou recriar seguindo `docs/runbooks/` se a sessão for nova). Rodar dentro de `BEGIN; ... ROLLBACK;` contra `dizpara_supabase-db-1`, confirmando que:
- A tabela é criada sem erro.
- `claim_google_api_requests` é criada sem erro.
- Os dois `cron.schedule(...)` executam sem erro (não precisam de commit pra validar sintaxe/semântica — `cron.schedule` grava no catálogo `cron.job`, então o ROLLBACK também desfaz o registro do cron, o que é esperado no dry-run).

Comando (via `MSYS_NO_PATHCONV=1` no Git Bash, mesmo padrão do resto desta sessão):
```bash
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "BEGIN;" -f /root/460_google_api_request_queue.sql -c "ROLLBACK;"
```
(subir o arquivo pro `/root/` via `--put` do `ssh_exec.py` antes, mesmo fluxo já usado nas migrations 456-459 desta sessão)

Expected: sem erro, e uma consulta rápida a `information_schema.tables`/`pg_proc` DENTRO do bloco (antes do ROLLBACK, ex: `-c "select 1 from pg_proc where proname='claim_google_api_requests';"` como parte da mesma sessão psql) confirma que existiu.

- [ ] **Passo 3: Aplicar de verdade**

Repetir sem o `ROLLBACK` (ou usar `-1` do psql pra rodar tudo numa transação e commitar no final):
```bash
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f /root/460_google_api_request_queue.sql
```

- [ ] **Passo 4: Verificar**

```bash
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c "select cron.job.jobname, cron.job.schedule from cron.job where jobname like 'dizpara-google-api-queue%';"
```
Expected: 2 linhas (`dizpara-google-api-queue-cleanup`, `dizpara-google-api-queue-heartbeat`).

```bash
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c "select count(*) from public.google_api_request_queue;"
```
Expected: `0` (tabela vazia, recém-criada).

- [ ] **Passo 5: Commit**

```bash
git add supabase/migrations/460_google_api_request_queue.sql
git commit -m "feat(leads): fila/trabalhador pra chamadas ao Google Places/Geocoding"
```

---

### Task 2: Cliente compartilhado da fila (`_shared/google-api-queue-client.ts`)

**Files:**
- Create: `supabase/functions/_shared/google-api-queue-client.ts`
- Create: `supabase/functions/_shared/google-api-queue-client.test.ts`

**Responsável:** Subagente implementador.

**Contexto pro subagente:** Este arquivo tem duas responsabilidades: (1) `enqueueAndWait` — usado por `collect-leads` pra enfileirar um pedido e esperar o resultado, em vez de chamar o Google direto; (2) `backoffMs` — função pura de backoff exponencial, usada pelo trabalhador (`process-google-api-queue`, Task 3) quando uma tentativa falha e ainda sobram tentativas. `interpretQueueRow` é a lógica pura que decide, dado o estado atual de uma linha da fila, se já assentou (concluída/falhada) ou se ainda precisa esperar — extraída separadamente pra ser testável sem precisar de um banco de verdade (o resto do arquivo faz I/O real com Supabase, então não é testado por unidade — só via verificação ao vivo na Task 5, seguindo o padrão já estabelecido neste projeto de só testar por unidade a lógica pura extraída).

- [ ] **Passo 1: Escrever o teste (falha primeiro)**

```typescript
// supabase/functions/_shared/google-api-queue-client.test.ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { interpretQueueRow, backoffMs } from './google-api-queue-client.ts'

Deno.test('interpretQueueRow - row nulo ainda não assentou', () => {
  assertEquals(interpretQueueRow(null), { settled: false })
})

Deno.test('interpretQueueRow - status pending ainda não assentou', () => {
  assertEquals(interpretQueueRow({ status: 'pending', result: null, error: null }), { settled: false })
})

Deno.test('interpretQueueRow - status processing ainda não assentou', () => {
  assertEquals(interpretQueueRow({ status: 'processing', result: null, error: null }), { settled: false })
})

Deno.test('interpretQueueRow - status done retorna sucesso com o result', () => {
  assertEquals(
    interpretQueueRow({ status: 'done', result: { places: [] }, error: null }),
    { settled: true, ok: true, result: { places: [] }, error: null },
  )
})

Deno.test('interpretQueueRow - status failed retorna falha com a mensagem de erro', () => {
  assertEquals(
    interpretQueueRow({ status: 'failed', result: null, error: 'Google fora do ar' }),
    { settled: true, ok: false, result: null, error: 'Google fora do ar' },
  )
})

Deno.test('interpretQueueRow - status failed sem mensagem usa fallback genérico', () => {
  assertEquals(
    interpretQueueRow({ status: 'failed', result: null, error: null }),
    { settled: true, ok: false, result: null, error: 'Pedido falhou na fila' },
  )
})

Deno.test('backoffMs - primeira tentativa usa o piso', () => {
  assertEquals(backoffMs(1), 500)
})

Deno.test('backoffMs - dobra a cada tentativa', () => {
  assertEquals(backoffMs(2), 1000)
  assertEquals(backoffMs(3), 2000)
})

Deno.test('backoffMs - nunca passa do teto de 5000ms', () => {
  assertEquals(backoffMs(10), 5000)
})
```

- [ ] **Passo 2: Rodar o teste, confirmar que falha**

Run: `cd supabase/functions && deno test --no-check --allow-env _shared/google-api-queue-client.test.ts`
Expected: FAIL — `Module not found` (o arquivo `google-api-queue-client.ts` ainda não existe).

- [ ] **Passo 3: Implementar**

```typescript
// supabase/functions/_shared/google-api-queue-client.ts
//
// Cliente compartilhado da fila de chamadas ao Google (Places Text Search +
// Geocoding) — collect-leads usa isso em vez de chamar o Google direto. O
// trabalhador de verdade (process-google-api-queue) processa a fila e ritma
// as chamadas reais; aqui só insere o pedido e espera o resultado aparecer.
//
// Achado real em produção (2026-09-02): a Places API (New) devolve, de forma
// intermitente, um 403 genérico que não é bloqueio real. Centralizar toda
// chamada numa fila com um único trabalhador ritmado resolve isso pra
// qualquer quantidade de orgs buscando ao mesmo tempo. Ver
// docs/superpowers/specs/2026-09-02-google-api-queue-design.md.

export type GoogleApiRequestType = 'search_text' | 'geocode'

const POLL_INTERVAL_MS = 200
const MAX_WAIT_MS = 45_000

export interface EnqueueResult<T> {
  ok: boolean
  result: T | null
  error: string | null
}

interface QueueRowState {
  status: string
  result: unknown
  error: string | null
}

type Settlement =
  | { settled: false }
  | { settled: true; ok: boolean; result: unknown; error: string | null }

// Lógica pura: dado o estado atual (ou ausência) de uma linha da fila, decide
// se já assentou (concluída ou falhada) e o que retornar. Extraída pra ser
// testável sem precisar de um banco real.
export function interpretQueueRow(row: QueueRowState | null): Settlement {
  if (!row) return { settled: false }
  if (row.status === 'done') return { settled: true, ok: true, result: row.result ?? null, error: null }
  if (row.status === 'failed') {
    return { settled: true, ok: false, result: null, error: row.error ?? 'Pedido falhou na fila' }
  }
  return { settled: false }
}

// Backoff exponencial pro trabalhador retentar uma linha que falhou mas ainda
// tem tentativas sobrando: 500ms, 1000ms, 2000ms, 4000ms, teto em 5000ms.
export function backoffMs(attempts: number): number {
  return Math.min(500 * 2 ** (attempts - 1), 5_000)
}

// deno-lint-ignore no-explicit-any
export async function enqueueAndWait<T>(
  requestType: GoogleApiRequestType,
  payload: Record<string, unknown>,
  orgId: string | null,
  // deno-lint-ignore no-explicit-any
  svcClient: any,
): Promise<EnqueueResult<T>> {
  const { data: inserted, error: insertErr } = await svcClient
    .from('google_api_request_queue')
    .insert({ request_type: requestType, payload, org_id: orgId })
    .select('id')
    .single()

  if (insertErr || !inserted?.id) {
    return { ok: false, result: null, error: insertErr?.message ?? 'Falha ao enfileirar pedido' }
  }

  const deadline = Date.now() + MAX_WAIT_MS
  while (Date.now() < deadline) {
    const { data: row } = await svcClient
      .from('google_api_request_queue')
      .select('status, result, error')
      .eq('id', inserted.id)
      .maybeSingle()

    const settlement = interpretQueueRow(row as QueueRowState | null)
    if (settlement.settled) {
      return { ok: settlement.ok, result: (settlement.result ?? null) as T | null, error: settlement.error }
    }

    await new Promise(r => setTimeout(r, POLL_INTERVAL_MS))
  }

  return { ok: false, result: null, error: 'Tempo de espera na fila esgotado' }
}
```

- [ ] **Passo 4: Rodar o teste, confirmar que passa**

Run: `cd supabase/functions && deno test --no-check --allow-env _shared/google-api-queue-client.test.ts`
Expected: `9 passed | 0 failed` (6 de `interpretQueueRow` + 3 de `backoffMs`).

- [ ] **Passo 5: Type-check**

Run: `cd supabase/functions && deno check _shared/google-api-queue-client.ts`
Expected: sem erros.

- [ ] **Passo 6: Commit**

```bash
git add supabase/functions/_shared/google-api-queue-client.ts supabase/functions/_shared/google-api-queue-client.test.ts
git commit -m "feat(leads): cliente compartilhado da fila de chamadas ao Google"
```

---

### Task 3: Edge Function trabalhadora (`process-google-api-queue`)

**Files:**
- Create: `supabase/functions/process-google-api-queue/index.ts`

**Responsável:** Subagente implementador. **Depende da Task 2** (importa `backoffMs`).

**Contexto pro subagente:** Esta função é o ÚNICO lugar que fala com o Google de verdade depois desta mudança. Ela é invocada de duas formas: (1) heartbeat de `pg_cron` a cada minuto (migration 460, Task 1), com header `X-Internal-Token`; (2) auto-encadeamento por ela mesma logo depois de processar um lote, se ainda sobrar fila — mesmo padrão de `scheduleNextBatch` em `supabase/functions/send-whatsapp/index.ts` (a chamada de auto-encadeamento precisa ser `await`ada ANTES do handler retornar a resposta HTTP, porque o Supabase destrói o isolate logo depois da resposta ser enviada — uma chamada "fire-and-forget" nunca teria garantia de completar). Não precisa aceitar chamada de usuário nenhuma — só `X-Internal-Token`.

O ritmo entre chamadas reais ao Google usa `check_rate_limit()` (já existe em produção, migration 116, `supabase/migrations/116_form_submit_rate_limit.sql`) em vez de um contador em memória — importante porque múltiplas invocações concorrentes desta função rodam em isolates Deno separados que NÃO compartilham memória entre si, então só um contador atômico no Postgres garante o ritmo global de verdade sob concorrência.

Este arquivo NÃO tem teste de unidade próprio (segue o padrão já estabelecido no projeto: arquivos com `Deno.serve` não são testados diretamente por unidade — só a lógica pura extraída pra `_shared/`, que já foi testada na Task 2). A verificação de correção vem da Task 5 (deploy + verificação ao vivo).

- [ ] **Passo 1: Escrever o arquivo completo**

```typescript
// supabase/functions/process-google-api-queue/index.ts
//
// Trabalhador único da fila de chamadas ao Google (Places Text Search +
// Geocoding) — captura lotes pendentes atomicamente, fala com o Google
// respeitando um ritmo global, grava o resultado de volta, e se reagenda
// sozinho enquanto houver fila. Ver
// docs/superpowers/specs/2026-09-02-google-api-queue-design.md.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { backoffMs } from '../_shared/google-api-queue-client.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-internal-token',
}

const SUPABASE_URL_ENV = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const INTERNAL_FUNCTION_TOKEN = Deno.env.get('INTERNAL_FUNCTION_TOKEN') ?? ''
const GOOGLE_MAPS_API_KEY = Deno.env.get('GOOGLE_MAPS_API_KEY') ?? ''

const BATCH_SIZE = 10
const FETCH_TIMEOUT_MS = 10_000

// Ritmo global entre chamadas reais ao Google — o mecanismo central que
// resolve o 403 intermitente achado em produção (2026-09-02). Reaproveita
// check_rate_limit() (migration 116, já em produção pro formulário público e
// pro Radar) em vez de um contador em memória: múltiplas invocações
// concorrentes deste worker (isolates Deno não compartilham memória) só têm
// ritmo correto de verdade com um contador atômico no Postgres. ~5 chamadas
// por segundo (≈300/min) fica bem abaixo do teto visível de 600/min no
// Console do Google Cloud, com folga pra suavizar rajadas sub-segundo.
const RATE_LIMIT_KEY = 'google-api-queue-worker'
const RATE_LIMIT_MAX_PER_WINDOW = 5
const RATE_LIMIT_WINDOW_SECONDS = 1
const RATE_LIMIT_POLL_MS = 100

const PLACES_NEW_FIELD_MASK = [
  'nextPageToken',
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.addressComponents',
  'places.nationalPhoneNumber', 'places.internationalPhoneNumber', 'places.websiteUri',
  'places.rating', 'places.userRatingCount', 'places.types', 'places.businessStatus', 'places.photos',
].join(',')

interface QueueRow {
  id: string
  request_type: 'search_text' | 'geocode'
  payload: Record<string, unknown>
  attempts: number
  max_attempts: number
}

// deno-lint-ignore no-explicit-any
async function waitForSlot(svcClient: any): Promise<void> {
  while (true) {
    const { data: withinLimit } = await svcClient.rpc('check_rate_limit', {
      p_key: RATE_LIMIT_KEY, p_max: RATE_LIMIT_MAX_PER_WINDOW, p_window_seconds: RATE_LIMIT_WINDOW_SECONDS,
    })
    if (withinLimit) return
    await new Promise(r => setTimeout(r, RATE_LIMIT_POLL_MS))
  }
}

// deno-lint-ignore no-explicit-any
async function callGoogle(svcClient: any, row: QueueRow): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  await waitForSlot(svcClient)
  try {
    if (row.request_type === 'search_text') {
      const { searchQuery, pageToken } = row.payload as { searchQuery: string; pageToken?: string }
      const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': GOOGLE_MAPS_API_KEY,
          'X-Goog-FieldMask': PLACES_NEW_FIELD_MASK,
        },
        body: JSON.stringify({
          textQuery: searchQuery,
          languageCode: 'pt-BR',
          ...(pageToken ? { pageToken } : {}),
        }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
      const json = await res.json()
      if (!res.ok || json.error) {
        return { ok: false, error: JSON.stringify(json.error ?? { status: res.status }) }
      }
      return { ok: true, result: json }
    }

    const { location } = row.payload as { location: string }
    const url = new URL('https://maps.googleapis.com/maps/api/geocode/json')
    url.searchParams.set('address', `${location}, Brasil`)
    url.searchParams.set('key', GOOGLE_MAPS_API_KEY)
    url.searchParams.set('language', 'pt-BR')
    url.searchParams.set('region', 'BR')
    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    const json = await res.json()
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` }
    }
    return { ok: true, result: json }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

// deno-lint-ignore no-explicit-any
async function processRow(svcClient: any, row: QueueRow): Promise<void> {
  const outcome = await callGoogle(svcClient, row)
  const attempts = row.attempts + 1

  if (outcome.ok) {
    await svcClient.from('google_api_request_queue').update({
      status: 'done', result: outcome.result, attempts, completed_at: new Date().toISOString(),
    }).eq('id', row.id)
    return
  }

  if (attempts >= row.max_attempts) {
    await svcClient.from('google_api_request_queue').update({
      status: 'failed', error: outcome.error, attempts, completed_at: new Date().toISOString(),
    }).eq('id', row.id)
    return
  }

  // Ainda sobra tentativa — volta pra 'pending' com um atraso crescente
  // (backoff de verdade) antes de poder ser capturada de novo, em vez de
  // reentrar na fila e ser pega imediatamente no mesmo lote.
  await svcClient.from('google_api_request_queue').update({
    status: 'pending', attempts, next_attempt_at: new Date(Date.now() + backoffMs(attempts)).toISOString(),
  }).eq('id', row.id)
}

// Auto-encadeamento — mesmo padrão de scheduleNextBatch em send-whatsapp:
// PRECISA ser aguardado antes do handler retornar, porque o Supabase destrói
// o isolate logo após a resposta ser enviada.
async function scheduleNextRun(): Promise<void> {
  try {
    const res = await fetch(`${SUPABASE_URL_ENV}/functions/v1/process-google-api-queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Token': INTERNAL_FUNCTION_TOKEN },
      body: '{}',
      signal: AbortSignal.timeout(20_000),
    })
    res.body?.cancel().catch(() => {})
  } catch (err) {
    console.error('[process-google-api-queue] scheduleNextRun falhou — heartbeat do cron cobre no próximo minuto:', err)
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })

  const internalToken = req.headers.get('x-internal-token') ?? ''
  if (!INTERNAL_FUNCTION_TOKEN || internalToken !== INTERNAL_FUNCTION_TOKEN) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const svcClient = createClient(SUPABASE_URL_ENV, SUPABASE_SERVICE_ROLE_KEY)

  const { data: batch, error: claimErr } = await svcClient.rpc('claim_google_api_requests', { p_batch_size: BATCH_SIZE })
  if (claimErr) {
    console.error('[process-google-api-queue] falha ao capturar lote:', claimErr.message)
    return new Response(JSON.stringify({ error: claimErr.message }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const rows = (batch ?? []) as QueueRow[]
  for (const row of rows) {
    await processRow(svcClient, row)
  }

  const { count } = await svcClient
    .from('google_api_request_queue')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'pending')

  if ((count ?? 0) > 0) {
    await scheduleNextRun()
  }

  return new Response(JSON.stringify({ processed: rows.length, remaining_pending: count ?? 0 }), {
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
})
```

- [ ] **Passo 2: Type-check**

Run: `cd supabase/functions && deno check process-google-api-queue/index.ts`
Expected: sem erros.

- [ ] **Passo 3: Commit**

```bash
git add supabase/functions/process-google-api-queue/index.ts
git commit -m "feat(leads): worker que processa a fila de chamadas ao Google"
```

---

### Task 4: Integrar `collect-leads/index.ts` com a fila

**Files:**
- Modify: `supabase/functions/collect-leads/index.ts`

**Responsável:** Subagente implementador. **Depende da Task 2** (importa `enqueueAndWait`).

**Contexto pro subagente:** Hoje mais cedo (nesta mesma sessão, commit `4d56b45`), `textSearch()` ganhou um retry manual (3 tentativas, 400ms/800ms) como mitigação imediata pro 403 intermitente do Google. Essa tarefa SUBSTITUI esse retry manual pela fila — o trabalhador (`process-google-api-queue`) passa a ser o único dono da lógica de retry/timeout, então o retry manual sai daqui. Isso é uma substituição deliberada, não uma regressão.

O contrato HTTP externo de `collect-leads` (o que `LeadSearchModal.tsx`, `Radar.tsx` e `CampaignCreateModal.tsx` recebem) **não muda em nada** — a mesma resposta de sempre, incluindo o campo `google_api_degraded` (adicionado hoje mais cedo) que continua funcionando exatamente igual, só que agora alimentado por "a fila não conseguiu terminar a tempo" em vez de "o retry manual esgotou".

Leia o arquivo atual (`supabase/functions/collect-leads/index.ts`) antes de editar — ele já foi modificado 2x hoje nesta sessão.

- [ ] **Passo 1: Adicionar o import**

Encontre o bloco de imports no topo do arquivo:
```typescript
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { requireActiveSubscription } from '../_shared/subscription-guard.ts'
import { resolvePhotoUrl } from '../_shared/place-photo.ts'
import { logError } from '../_shared/log-error.ts'
import { embedTexts } from '../_shared/embeddings.ts'
```

Adicione logo depois:
```typescript
import { enqueueAndWait } from '../_shared/google-api-queue-client.ts'
```

- [ ] **Passo 2: Substituir `textSearch()`**

Encontre a função `textSearch` completa (começa com o comentário "Achado real em produção (2026-09-02)..." e o retry manual de hoje). Substitua a função inteira por:

```typescript
// Fase 1 da fila de resiliência multi-tenant (2026-09-02): textSearch() não
// fala mais com o Google direto — enfileira o pedido e espera o trabalhador
// (process-google-api-queue) processar, que já ritma e retenta. Ver
// docs/superpowers/specs/2026-09-02-google-api-queue-design.md.
async function textSearch(
  searchQuery: string,
  orgId: string,
  // deno-lint-ignore no-explicit-any
  svcClient: any,
): Promise<{ places: PlaceFull[]; hadPersistentError: boolean }> {
  const places: PlaceFull[] = []
  let pageToken: string | undefined
  let hadPersistentError = false

  for (let page = 0; page < 3; page++) {
    const { ok, result, error } = await enqueueAndWait<{ places?: PlaceNew[]; nextPageToken?: string }>(
      'search_text',
      { searchQuery, pageToken },
      orgId,
      svcClient,
    )

    if (!ok || !result) {
      console.warn('[collect-leads] search_text falhou na fila:', error)
      hadPersistentError = true
      break
    }

    for (const p of result.places ?? []) {
      const { city, state } = extractCityState(mapAddressComponentsNew(p.addressComponents), p.formattedAddress)
      // "BUSINESS_STATUS_UNSPECIFIED" é o default do Google quando não sabe — trata
      // como ausente (undefined), não como um status confirmado, mesma semântica que
      // o resto do código já espera de "business_status" opcional.
      const businessStatus = p.businessStatus && p.businessStatus !== 'BUSINESS_STATUS_UNSPECIFIED'
        ? p.businessStatus
        : undefined
      places.push({
        place_id: p.id,
        name: p.displayName?.text ?? '',
        formatted_address: p.formattedAddress,
        rating: p.rating,
        user_ratings_total: p.userRatingCount,
        business_status: businessStatus,
        types: p.types,
        photo_reference: p.photos?.[0]?.name,
        formatted_phone_number: p.nationalPhoneNumber,
        international_phone_number: p.internationalPhoneNumber,
        website: p.websiteUri,
        city, state,
      })
    }

    pageToken = result.nextPageToken
    if (!pageToken) break
  }
  return { places, hadPersistentError }
}
```

- [ ] **Passo 3: Remover a constante `PLACES_NEW_FIELD_MASK` do `collect-leads`**

Essa constante só era usada dentro do `textSearch()` antigo (a chamada HTTP direta ao Google). Agora ela vive só no trabalhador (Task 3) — remova a declaração de `PLACES_NEW_FIELD_MASK` de `collect-leads/index.ts` (procure por `const PLACES_NEW_FIELD_MASK = [`).

- [ ] **Passo 4: Substituir `geocodeLocation()`**

Encontre a função `geocodeLocation` completa e substitua por:

```typescript
async function geocodeLocation(
  location: string,
  orgId: string,
  // deno-lint-ignore no-explicit-any
  svcClient: any,
): Promise<GeoInfo | null> {
  const locationKey = location.toLowerCase().trim()

  const { data: cached } = await svcClient
    .from('geocode_cache')
    .select('city, state, state_short, is_large_city')
    .eq('location_key', locationKey)
    .maybeSingle()

  if (cached) {
    return { city: cached.city, state: cached.state, stateShort: cached.state_short, isLargeCity: cached.is_large_city }
  }

  const { ok, result } = await enqueueAndWait<{
    status: string
    results?: Array<{ address_components: Array<{ long_name: string; short_name: string; types: string[] }> }>
  }>('geocode', { location }, orgId, svcClient)

  if (!ok || !result || result.status !== 'OK' || !result.results?.length) return null

  try {
    const comps = result.results[0].address_components
    const cityComp = comps.find(c => c.types.includes('locality') || c.types.includes('administrative_area_level_2'))
    const stateComp = comps.find(c => c.types.includes('administrative_area_level_1'))

    const city = cityComp?.long_name ?? location
    const state = stateComp?.long_name ?? ''
    const stateShort = stateComp?.short_name ?? ''
    // Detecta capital pela cidade GEOCODIFICADA (city), não pela string crua: o usuário
    // digita "Recife PE", "Recife - PE" etc., que não casariam com "recife" no set.
    // O geocode normaliza para a locality ("Recife"), garantindo a expansão por zonas.
    const isLargeCity = LARGE_CITIES.has(city.toLowerCase().trim()) ||
                        LARGE_CITIES.has(location.toLowerCase().trim())

    const geo: GeoInfo = { city, state, stateShort, isLargeCity }
    const { error: cacheWriteErr } = await svcClient.from('geocode_cache').upsert(
      { location_key: locationKey, city, state, state_short: stateShort, is_large_city: isLargeCity },
      { onConflict: 'location_key' },
    )
    if (cacheWriteErr) console.warn('[collect-leads] geocode cache write error:', cacheWriteErr.message)

    return geo
  } catch {
    return null
  }
}
```

- [ ] **Passo 5: Atualizar `getPlacesWithCache()` — remover o parâmetro `mapsKey`**

Encontre a assinatura da função (procure por `async function getPlacesWithCache(`):
```typescript
async function getPlacesWithCache(
  searchQuery: string,
  queryText: string,
  locationText: string | undefined,
  orgId: string,
  // deno-lint-ignore no-explicit-any
  svcClient: any,
  mapsKey: string,
): Promise<PlaceLookupResult> {
```

Substitua por (remove `mapsKey`):
```typescript
async function getPlacesWithCache(
  searchQuery: string,
  queryText: string,
  locationText: string | undefined,
  orgId: string,
  // deno-lint-ignore no-explicit-any
  svcClient: any,
): Promise<PlaceLookupResult> {
```

Dentro do corpo dessa mesma função, encontre a linha:
```typescript
  // 4/4 — Chamada real. textSearch() já tenta de novo internamente antes de
  // desistir — hadPersistentError só é true se TODAS as tentativas falharem.
  const { places, hadPersistentError } = await textSearch(searchQuery, mapsKey)
```

Substitua por:
```typescript
  // 4/4 — Chamada real. A fila (process-google-api-queue) já tenta de novo
  // internamente antes de desistir — hadPersistentError só é true se ela
  // esgotar as tentativas.
  const { places, hadPersistentError } = await textSearch(searchQuery, orgId, svcClient)
```

- [ ] **Passo 6: Atualizar o call site de `getPlacesWithCache()` no loop principal**

Encontre (dentro do loop `for (let i = 0; i < allEntries.length; i++)`):
```typescript
      const lookup = await getPlacesWithCache(
        entry.searchQ, entry.queryText, entry.locText,
        profile.org_id, serviceClient, mapsKey,
      )
```

Substitua por:
```typescript
      const lookup = await getPlacesWithCache(
        entry.searchQ, entry.queryText, entry.locText,
        profile.org_id, serviceClient,
      )
```

- [ ] **Passo 7: Atualizar o call site de `geocodeLocation()`**

Encontre:
```typescript
    const geoPromise = (!isMulti && body.location)
      ? geocodeLocation(body.location, mapsKey, serviceClient)
      : Promise.resolve(null)
```

Substitua por:
```typescript
    const geoPromise = (!isMulti && body.location)
      ? geocodeLocation(body.location, profile.org_id, serviceClient)
      : Promise.resolve(null)
```

- [ ] **Passo 8: Type-check**

Run: `cd supabase/functions && deno check collect-leads/index.ts`
Expected: sem erros. Se aparecer erro de `mapsKey declarado mas não usado` em algum outro ponto, NÃO remova a declaração de `mapsKey` no topo do handler principal (`const mapsKey = Deno.env.get('GOOGLE_MAPS_API_KEY')`) — ela ainda é usada por `resolvePhotosForPlaces`/`resolvePhotoUrl` (resolução de fotos, fora do escopo desta fila, ver spec).

- [ ] **Passo 9: Rodar a suíte de testes completa (regressão)**

Run: `cd supabase/functions && deno test --no-check --allow-env _shared/ qualify-leads-manual/ classify-lead-responses/ trigger-processor/`
Expected: todos os testes já existentes continuam passando (nenhuma mudança nesta tarefa deveria afetá-los — é só confirmação de que nada quebrou por engano).

- [ ] **Passo 10: Commit**

```bash
git add supabase/functions/collect-leads/index.ts
git commit -m "refactor(leads): collect-leads usa a fila em vez de chamar o Google direto"
```

---

### Task 5: Deploy e verificação ao vivo

**Responsável:** Controller (não subagente) — envolve SSH em produção real.

**Files:** nenhum arquivo novo — só deploy dos artefatos das Tasks 1-4.

- [ ] **Passo 1: Confirmar que a migration da Task 1 já está aplicada**

```bash
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c "select 1 from pg_proc where proname='claim_google_api_requests';"
```
Expected: 1 linha. Se a Task 1 ainda não foi deployada (plano executado fora de ordem), aplicar agora seguindo os Passos 2-4 da Task 1.

- [ ] **Passo 2: Criar a pasta da função nova no servidor e subir os 2 arquivos**

```bash
# via ssh_exec.py, MSYS_NO_PATHCONV=1 obrigatório no Git Bash
ssh_exec.py "mkdir -p /etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/process-google-api-queue"
ssh_exec.py --put "supabase/functions/process-google-api-queue/index.ts" "/root/process-google-api-queue-index.ts"
ssh_exec.py --put "supabase/functions/_shared/google-api-queue-client.ts" "/root/google-api-queue-client.ts"
ssh_exec.py --put "supabase/functions/collect-leads/index.ts" "/root/collect-leads-index-v2.ts"
```

- [ ] **Passo 3: Mover pros destinos reais (com backup) e reiniciar o container**

```bash
FDIR=/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions
cp /root/process-google-api-queue-index.ts $FDIR/process-google-api-queue/index.ts
cp $FDIR/_shared/google-api-queue-client.ts $FDIR/_shared/google-api-queue-client.ts.bak_$(date +%s) 2>/dev/null || true
cp /root/google-api-queue-client.ts $FDIR/_shared/google-api-queue-client.ts
cp $FDIR/collect-leads/index.ts $FDIR/collect-leads/index.ts.bak_$(date +%s)
cp /root/collect-leads-index-v2.ts $FDIR/collect-leads/index.ts
cd /etc/easypanel/projects/dizpara/supabase/code/supabase/code
docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.dizpara-secrets.yml restart functions
```

- [ ] **Passo 4: Boot-health-check**

```bash
curl -s -o /dev/null -w 'process-google-api-queue: %{http_code}\n' -X POST https://api.dizpara.com/functions/v1/process-google-api-queue
curl -s -o /dev/null -w 'collect-leads: %{http_code}\n' -X POST https://api.dizpara.com/functions/v1/collect-leads
```
Expected: `process-google-api-queue` → `401` (sem `X-Internal-Token`, esperado). `collect-leads` → `401` (sem JWT, esperado). Nunca `500`.

- [ ] **Passo 5: Verificar que o heartbeat consegue chamar a função (end-to-end do cron)**

Esperar até 1 minuto e checar os logs:
```bash
docker logs dizpara_supabase-functions-1 --since 90s 2>&1 | grep -i "process-google-api-queue"
```
Expected: pelo menos uma linha `serving the request with /home/deno/functions/process-google-api-queue` (confirma que o cron heartbeat está conseguindo invocar a função — mesmo com a fila vazia, retornando `remaining_pending: 0` sem processar nada).

- [ ] **Passo 6: Regressão — busca única continua idêntica**

Reusar a técnica já usada nesta sessão (capturar JWT via `get_fresh_token.py`, chamar `collect-leads` direto):
```bash
curl -s -X POST "https://api.dizpara.com/functions/v1/collect-leads" \
  -H "Authorization: Bearer $TOKEN" -H "apikey: $ANON_KEY" -H "Content-Type: application/json" \
  -d '{"query":"<nicho nunca buscado>","location":"<cidade nunca buscada>","maxResults":15}'
```
Expected: mesmo formato de resposta de sempre (`inserted`, `skipped`, `quota_remaining`, `auto_expanded`, `queries_tried`, `google_api_degraded`), com `google_api_degraded: false` e leads reais inseridos — idêntico ao comportamento de antes da fila, do ponto de vista do chamador.

Confirmar também, via SQL, que a linha da fila foi processada de ponta a ponta:
```bash
docker exec dizpara_supabase-db-1 psql -U postgres -d postgres -c "select request_type, status, attempts from public.google_api_request_queue order by created_at desc limit 10;"
```
Expected: linhas com `status='done'`.

**Limpar o lead de teste** criado por essa verificação (mesmo procedimento já usado hoje nesta sessão — `DELETE FROM leads WHERE id = '...'` + `release_leads(org_id, N, 0)` pra devolver a cota).

- [ ] **Passo 7: Verificação de concorrência — o motivo de tudo isso**

Disparar 5+ buscas SIMULTÂNEAS (nichos/cidades diferentes entre si, pra gerar chamadas reais e não bater no cache) usando `curl` em paralelo (`&` no fim de cada linha + `wait`, ou `xargs -P`):
```bash
for i in 1 2 3 4 5; do
  curl -s -X POST "https://api.dizpara.com/functions/v1/collect-leads" \
    -H "Authorization: Bearer $TOKEN" -H "apikey: $ANON_KEY" -H "Content-Type: application/json" \
    -d "{\"query\":\"Pizzaria\",\"location\":\"Cidade Teste $i\",\"maxResults\":10}" &
done
wait
```
Expected: todas as 5 respostas voltam com `google_api_degraded: false` (ou, na pior hipótese aceitável, uma minoria com `true` mas NENHUMA travando/nunca respondendo) — confirmando que o ritmo global via `check_rate_limit` está protegendo contra a rajada que causou o 403 original, mesmo com múltiplas "orgs" (chamadas concorrentes) batendo ao mesmo tempo.

**Limpar os leads de teste criados por essa verificação**, mesmo procedimento do Passo 6.

- [ ] **Passo 8: Push do frontend (se algo mudou)**

Nenhuma mudança de frontend nesta Fase 1 (contrato de `collect-leads` idêntico) — **pular o deploy de frontend**. Confirmar isso é verdade checando os arquivos tocados pelos commits das Tasks 1-4:
```bash
git show --stat HEAD~4..HEAD -- src/
```
(ajustar `~4` pro número real de commits feitos nas Tasks 1-4, caso algum passo tenha exigido commits extras)

Expected: saída vazia (nenhum arquivo em `src/` foi tocado pelas Tasks 1-4 — todas as mudanças ficaram em `supabase/`).

- [ ] **Passo 9: Push dos commits pro GitHub**

```bash
git push
```

---

## Fora de escopo (registrado, não implementar aqui)

- Fase 2 (busca assíncrona + progresso ao vivo via Realtime na tela de Leads) — brainstorming separado, depois desta fase estar no ar e estável.
- Fila pra resolução de fotos (`resolvePhotoUrl`) — motivo documentado na spec (binário não cabe bem no formato jsonb da fila, e não é onde o 403 de hoje aconteceu).
- Priorização por plano na ordem da fila — coluna `priority` já existe pronta pra isso, mas usa `0` pra todo mundo por enquanto.
- Pipeline de disparo de campanhas (WhatsApp) — sub-projeto independente, a ser brainstormado em seguida.
