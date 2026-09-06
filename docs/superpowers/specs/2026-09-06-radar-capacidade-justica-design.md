# Radar — Ajuste de Capacidade e Justiça Entre Orgs

**Contexto:** durante a auditoria de concorrência de 2026-09-06 (ver memória `project_concurrency_audit_2026_09_06`), confirmamos que `run-radar-scans` processa no máximo `MAX_BATCH=3` monitores a cada tick do cron (`*/30 * * * *`), **globalmente** (não por org), ordenados estritamente por `next_scan_at ASC` — ou seja, uma org com muitos monitores atrasados pode fazer as de outras orgs esperarem indefinidamente (FIFO cross-tenant), e o teto de 144 monitores/dia no sistema inteiro não escala pra centenas/milhares de orgs usando Radar ativamente. Não é um bug de corrupção de dado — é um limite de capacidade conhecido pelo próprio time (já existe um alerta Sentry quando o backlog passa de `MAX_BATCH*10`).

O usuário aprovou resolver isso reaproveitando um padrão de justiça-entre-orgs (round-robin) que **já está provado em produção** no `flow-processor` (`claim_pending_flow_runs`, migration 462), com uma exigência explícita: "muito cuidado para nao quebrar nada e nem criar nenhum risco ou chamadas erradas para API".

## Garantia central: a fila do Google não muda em nada

O verdadeiro limite de segurança contra "chamada errada pra API"/excesso de custo já existe e não será tocado: toda chamada real ao Google Places passa por `google_api_request_queue`, processada por um único worker (`process-google-api-queue`) que respeita `check_rate_limit('google-api-queue-worker', 5, 1s)` — um limite atômico de 5 chamadas/segundo, **independente de quantos monitores este trabalho está tentando processar ao mesmo tempo**. Aumentar a frequência do cron e o tamanho do lote controla só *quantos monitores entram na fila mais cedo*, nunca *quantas chamadas por segundo saem dela pro Google*. Em regime normal (sem backlog acumulado), o volume total de chamadas por dia não muda — só passa a acontecer no horário certo em vez de atrasado, porque estamos apenas drenando mais rápido um trabalho que já estava agendado.

## Mudanças

### 1. Frequência do cron: `*/30 * * * *` → `*/5 * * * *`

`supabase/migrations/192_radar_cron.sql` originalmente agendou `dizpara-run-radar-scans` usando o padrão já estabelecido neste projeto pra reagendar com segurança: `cron.unschedule()` do job antigo (dentro de um bloco `DO $$ BEGIN ... EXCEPTION WHEN OTHERS THEN NULL; END $$` pra não falhar se o job ainda não existir) seguido de um `cron.schedule()` novo com o MESMO nome. A nova migration replica exatamente esse padrão (confirmado lendo o texto da migration 192 — não assumido), trocando só o cron expression pra `*/5 * * * *`:

```sql
DO $$ BEGIN
  BEGIN PERFORM cron.unschedule('dizpara-run-radar-scans'); EXCEPTION WHEN OTHERS THEN NULL; END;
END $$;

SELECT cron.schedule(
  'dizpara-run-radar-scans',
  '*/5 * * * *',
  $cron_cmd$ SELECT public.trigger_radar_scans(); $cron_cmd$
);
```

`trigger_radar_scans()` em si não muda — mesmo Vault secret (`cron_secret`, corrigido na migration 468), mesma chamada HTTP pro Edge Function.

### 2. Lote por execução: `MAX_BATCH` 3 → 5

Mudança de constante em `run-radar-scans/index.ts`. Aumento moderado — o objetivo real de throughput vem da frequência 6x maior, não de processar muito mais por vez (isso mantém cada execução curta e previsível).

### 3. Seleção de monitores devidos: nova função SQL só de leitura, sem tocar a lógica de claim

Hoje a seleção é um `.select().eq('scanning', false).lte('next_scan_at', now).order('next_scan_at').limit(MAX_BATCH)` puro via cliente Supabase — FIFO global. Isso não dá pra expressar `row_number() over (partition by org_id)` (PostgREST não suporta window functions), então criamos uma função SQL nova, **somente leitura** (não faz claim, não muda nenhuma linha):

```sql
CREATE OR REPLACE FUNCTION public.radar_due_monitors_fair(p_limit int)
RETURNS SETOF public.radar_monitors
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT m.* FROM (
    SELECT *, row_number() over (partition by org_id order by next_scan_at asc) as rn
    FROM public.radar_monitors
    WHERE active = true AND scanning = false AND next_scan_at <= now()
  ) m
  ORDER BY rn ASC, next_scan_at ASC
  LIMIT p_limit;
$$;
```

Isso reproduz exatamente o padrão de justiça já usado em `claim_pending_flow_runs` (rodízio por org, dentro de cada org FIFO por data de vencimento). `run-radar-scans/index.ts` troca a chamada `.select(...)` por uma chamada RPC a esta função, e **todo o resto do fluxo continua idêntico**: o laço que reivindica cada monitor um por um via `UPDATE ... WHERE scanning=false` (a lógica atômica já comprovada) não muda uma linha. Isso isola a única mudança real em "quais candidatos entram na lista e em que ordem" — a parte que já funciona (reivindicar com segurança) fica intocada, minimizando risco de regressão.

### 4. Orçamento de tempo dentro do laço (proteção nova, pedida explicitamente)

Hoje, se a fila do Google estiver congestionada, um monitor processado dentro do laço pode esperar até 45s (`MAX_WAIT_MS` em `google-api-queue-client.ts`) por combo. Com `MAX_BATCH=5`, o pior caso teórico (5 monitores × múltiplos combos × 45s de espera cada) poderia se aproximar do limite de tempo do Edge Function. Adicionamos uma verificação de relógio dentro do laço principal:

```ts
const TIME_BUDGET_MS = 100_000 // margem sob o timeout real da função
const batchStartedAt = Date.now()
for (const monitor of dueMonitors) {
  if (Date.now() - batchStartedAt > TIME_BUDGET_MS) {
    console.log('[run-radar-scans] orçamento de tempo esgotado, parando lote — restante fica pro próximo tick (5 min)')
    break
  }
  // ...processamento do monitor, inalterado...
}
```

Um monitor não processado por causa desse corte **nunca foi reivindicado** (`scanning` continua `false`), então ele simplesmente aparece de novo na próxima consulta de `radar_due_monitors_fair()`, 5 minutos depois — não 30 como hoje. Nenhum estado "preso" é criado por este corte.

### 5. Alerta de backlog

O limiar do alerta Sentry (hoje `MAX_BATCH * 10` = 30) escala automaticamente pra 50 com o novo `MAX_BATCH=5` — mantém a mesma lógica proporcional, sem mudança de código adicional.

## O que NÃO muda

- Nenhuma linha da fila do Google (`google_api_request_queue`, `process-google-api-queue`, `check_rate_limit`) é tocada.
- A lógica de reivindicar um monitor (`UPDATE ... WHERE scanning=false`), liberar no `finally`, e recuperar órfãos presos há mais de 1h — tudo isso continua byte-a-byte igual.
- Nenhuma mudança na lógica de scan em si (combos, `combo_rotation_offset`, dedupe, auto-accept/auto-enroll).

## Testes (antes de considerar pronto)

1. Dry-run da nova função `radar_due_monitors_fair()` em `BEGIN;`/`ROLLBACK;`, com dado real da org de teste (DizPara Admin) — confirmar que retorna monitores devidos na ordem esperada.
2. `deno check`/`deno test` no `run-radar-scans/index.ts` (comparar contagem de erros baseline via `git stash`, igual ao padrão já usado nesta sessão).
3. Teste funcional ao vivo, na org de teste: criar ou usar um monitor existente, forçar `next_scan_at` pro passado, confirmar que a próxima execução do cron (agora a cada 5 min) o processa corretamente — mesmo resultado de antes, só que mais rápido.
4. Confirmar ao vivo (via `/admin/sistema`) que o job `dizpara-run-radar-scans` passa a rodar a cada ~5 min em vez de ~30, sem nenhuma falha reportada na coluna "Falhas recentes".
5. Deixar rodando por pelo menos 2-3 ciclos reais em produção e reconferir o painel de custo da Places API (`/admin/sistema`) pra confirmar que o volume de chamadas reais não disparou de forma anormal (deve refletir só o backlog sendo drenado mais rápido, não um aumento real de volume).
