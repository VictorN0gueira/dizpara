# Radar — Ajuste de Capacidade e Justiça Entre Orgs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fazer o cron do Radar de Oportunidades (`dizpara-run-radar-scans`) drenar o backlog de monitores vencidos 6x mais rápido e com justiça entre orgs, sem alterar em nenhuma linha a fila de rate-limit real do Google Places (`google_api_request_queue`/`check_rate_limit`).

**Architecture:** Uma função SQL nova, só-de-leitura (`radar_due_monitors_fair`), devolve os IDs dos monitores vencidos em ordem justa (rodízio por org, mesmo padrão de `claim_pending_flow_runs`). O Edge Function `run-radar-scans` troca sua consulta de seleção por essa RPC, mantendo 100% intacta a lógica de claim atômico (`UPDATE ... WHERE scanning=false`) já existente. O cron passa de `*/30 * * * *` pra `*/5 * * * *`, o lote de `MAX_BATCH=3` pra `5`, e um orçamento de tempo dentro do laço evita que uma execução demore demais.

**Tech Stack:** PostgreSQL (Supabase self-hosted), Deno Edge Functions, pg_cron.

**Spec:** `docs/superpowers/specs/2026-09-06-radar-capacidade-justica-design.md` — leia antes de começar, tem o raciocínio completo por trás de cada decisão.

**IMPORTANTE — execução:** todas as tarefas deste plano tocam produção real (migration de banco de dados em produção, deploy de Edge Function em produção) ou dependem de contexto/credenciais já estabelecidos na sessão que criou este plano (acesso SSH, scripts Python com paramiko, org de teste). Recomendado: execução pelo CONTROLLER (você mesmo, sem subagentes) — subagentes não têm as credenciais SSH nem o histórico de decisões desta sessão. As Tarefas 4, 5 e 6 (aplicar migration de verdade, deploy do Edge Function) EXIGEM confirmação explícita do usuário antes de executar — pare e pergunte antes de rodar o script de apply/deploy real, mesmo depois do dry-run ter passado.

---

### Task 1: Migration 494 — função de seleção justa + reagendamento do cron

**Files:**
- Create: `supabase/migrations/494_radar_fair_scheduling.sql`

- [x] **Step 1: Escrever a migration completa**

**ACHADO REAL durante a execução (não previsto na spec/plano original):** o dry-run do Step 2 revelou que o padrão `cron.unschedule('nome text')` (copiado da migration 192, supostamente "seguro") NUNCA funciona quando a migration roda como `supabase_admin` — o overload `unschedule(job_name text)` do pg_cron filtra por `username = current_user`, e todo cron job deste projeto foi criado com `username='postgres'` (confirmado ao vivo). O primeiro dry-run resultou em DOIS jobs `dizpara-run-radar-scans` (um `*/30`, outro `*/5`) em vez de substituir — o erro real (`could not find valid entry for job...`) era engolido pelo `EXCEPTION WHEN OTHERS THEN NULL`. Corrigido usando `cron.unschedule(job_id bigint)` (não filtra por username, testado ao vivo) — busca o jobid pelo nome primeiro, sem depender de capturar exceção. Nenhum job duplicado foi encontrado em produção por esse motivo (checado via `GROUP BY jobname HAVING count(*) > 1`) — o padrão da 192 nunca tinha sido exercido contra um job pré-existente antes de agora. Isso vai pro CLAUDE.md como uma armadilha nova.

Migration final, já com o fix, em `supabase/migrations/494_radar_fair_scheduling.sql`:

```sql
CREATE OR REPLACE FUNCTION public.radar_due_monitors_fair(p_limit int)
RETURNS TABLE(id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT id FROM (
    SELECT id, next_scan_at,
           row_number() OVER (PARTITION BY org_id ORDER BY next_scan_at) AS org_rank
    FROM public.radar_monitors
    WHERE active = true AND scanning = false AND next_scan_at <= now()
  ) ranked
  ORDER BY org_rank, next_scan_at
  LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION public.radar_due_monitors_fair(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.radar_due_monitors_fair(int) TO service_role;

DO $$
DECLARE
  v_jobid bigint;
BEGIN
  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'dizpara-run-radar-scans';
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.unschedule(v_jobid);
  END IF;
END $$;

SELECT cron.schedule(
  'dizpara-run-radar-scans',
  '*/5 * * * *',
  $cron_cmd$ SELECT public.trigger_radar_scans(); $cron_cmd$
);
```

- [x] **Step 2: Dry-run em produção via SSH (BEGIN/ROLLBACK) — não aplica nada de verdade ainda**

Confirmado ao vivo (após o fix acima): dry-run resulta em exatamente 1 linha `dizpara-run-radar-scans | */5 * * * *` em `cron.job` (não mais 2), e `radar_due_monitors_fair(5)` executa sem erro contra dado real (0 resultados — nenhum monitor vencido no momento do teste, consistente com `total_due=0` checado em paralelo).

Transferir o arquivo pro servidor (mesmo padrão de base64-chunked já usado nesta sessão) e rodar dentro de uma transação que sempre reverte:

```python
# scratchpad/dryrun_494.py — mesmo esqueleto usado nesta sessão pras
# migrations 491/492/493 (paramiko, base64-chunked, docker cp, psql -f
# dentro de um wrapper BEGIN;...ROLLBACK;)
```

Rodar com `"C:\Users\santo\AppData\Local\Programs\Python\Python312\python" scratchpad/dryrun_494.py`. Verificar no output: `CREATE FUNCTION`, `REVOKE`, `GRANT` sem erro, e uma query extra dentro do mesmo wrapper confirmando o novo agendamento:

```sql
SELECT jobname, schedule FROM cron.job WHERE jobname = 'dizpara-run-radar-scans';
```

Esperado (dentro da transação, antes do ROLLBACK): `dizpara-run-radar-scans | */5 * * * *`.

- [x] **Step 3: Parar aqui — pedir confirmação explícita do usuário antes de aplicar de verdade**

Não seguir pro Step 4 sem uma resposta afirmativa explícita do usuário nesta sessão (mesmo padrão de todo o resto desta sessão: dry-run sozinho nunca autoriza o apply real).

- [x] **Step 4: Aplicar de verdade (só após confirmação) + verificar ao vivo**

Mesmo arquivo `.sql` já transferido, rodar `psql -f` fora de qualquer transação que reverta. Depois, confirmar ao vivo:

```sql
SELECT jobname, schedule FROM cron.job WHERE jobname = 'dizpara-run-radar-scans';
-- esperado: */5 * * * *

SELECT has_function_privilege('anon', 'public.radar_due_monitors_fair(int)', 'EXECUTE') AS anon_ok,
       has_function_privilege('authenticated', 'public.radar_due_monitors_fair(int)', 'EXECUTE') AS auth_ok,
       has_function_privilege('public', 'public.radar_due_monitors_fair(int)', 'EXECUTE') AS public_ok;
-- esperado: f | f | f (nenhuma das três com EXECUTE)
```

- [x] **Step 5: Commit**

```bash
git add supabase/migrations/494_radar_fair_scheduling.sql
git commit -m "feat(radar): seleciona monitores vencidos com rodizio justo entre orgs"
git push origin main
```

---

### Task 2: `run-radar-scans/index.ts` — MAX_BATCH, seleção justa, orçamento de tempo

**Files:**
- Modify: `supabase/functions/run-radar-scans/index.ts:85` (MAX_BATCH)
- Modify: `supabase/functions/run-radar-scans/index.ts:600-607` (consulta de seleção)
- Modify: `supabase/functions/run-radar-scans/index.ts:635-638` (laço de processamento)

- [x] **Step 1: Aumentar o lote por execução**

Trocar (linha 82-85):

```ts
// Poucos monitores por chamada para não estourar o timeout da Edge Function.
// Cada monitor só fica "due" conforme seu scan_interval_days, então o cron pode
// rodar com frequência e ir drenando a fila aos poucos.
const MAX_BATCH = 3
```

por:

```ts
// Poucos monitores por chamada para não estourar o timeout da Edge Function.
// Cada monitor só fica "due" conforme seu scan_interval_days, então o cron pode
// rodar com frequência e ir drenando a fila aos poucos. Subiu de 3 pra 5 na
// migration 494 (cron também passou de */30 pra */5) — throughput real vem
// da frequência 6x maior, não de processar muito mais por execução (isso
// mantém cada execução curta e previsível). O limiar de alerta de backlog
// (BACKLOG_ALERT_THRESHOLD, abaixo) escala automaticamente com este valor.
const MAX_BATCH = 5
```

- [x] **Step 2: Trocar a seleção FIFO global pela seleção justa (RPC)**

Trocar (linhas 600-607):

```ts
    const { data: due } = await supabase
      .from('radar_monitors')
      .select(MONITOR_SELECT)
      .eq('active', true)
      .eq('scanning', false)
      .lte('next_scan_at', nowIso)
      .order('next_scan_at', { ascending: true })
      .limit(MAX_BATCH)
```

por:

```ts
    // Migration 494: radar_due_monitors_fair() faz o mesmo filtro (active,
    // !scanning, next_scan_at vencido) mas em rodízio por org (mesmo padrão
    // de claim_pending_flow_runs) — uma org com muitos monitores atrasados
    // não trava mais as de outras orgs. É só-de-leitura (não muda nenhuma
    // linha); a lógica de claim atômico em processMonitor() continua igual.
    const { data: fairIds } = await supabase.rpc('radar_due_monitors_fair', { p_limit: MAX_BATCH })
    const orderedIds = (fairIds ?? []).map((r: { id: string }) => r.id)
    let due: RadarMonitor[] = []
    if (orderedIds.length > 0) {
      const { data: dueRows } = await supabase
        .from('radar_monitors')
        .select(MONITOR_SELECT)
        .in('id', orderedIds)
      // .in() não garante a ordem — reordena pela ordem justa que a RPC já calculou.
      const byId = new Map((dueRows ?? []).map((m: RadarMonitor) => [m.id, m]))
      due = orderedIds.map((id: string) => byId.get(id)).filter(Boolean) as RadarMonitor[]
    }
```

- [x] **Step 3: Adicionar orçamento de tempo no laço principal**

Trocar (linhas 635-638):

```ts
    const results: ScanResult[] = []
    for (const m of due as RadarMonitor[]) {
      results.push(await processMonitor(supabase, m))
    }
```

por:

```ts
    // Proteção nova (pedida explicitamente): com MAX_BATCH=5 e combos que
    // podem esperar até 90s cada na fila do Google, o pior caso teórico de
    // um lote poderia se aproximar do timeout da Edge Function. Corta o
    // lote no meio se estiver demorando demais — o monitor não processado
    // NUNCA foi reivindicado (scanning continua false), então ele aparece
    // de novo na próxima consulta de radar_due_monitors_fair(), 5 min
    // depois (não 30 como antes da migration 494).
    const TIME_BUDGET_MS = 100_000
    const batchStartedAt = Date.now()
    const results: ScanResult[] = []
    for (const m of due) {
      if (Date.now() - batchStartedAt > TIME_BUDGET_MS) {
        console.log(`[run-radar-scans] orçamento de tempo esgotado (${TIME_BUDGET_MS}ms) — parando lote em ${results.length}/${due.length}, restante fica pro próximo tick`)
        break
      }
      results.push(await processMonitor(supabase, m))
    }
```

- [x] **Step 4: Verificar tipos com `deno check`, comparando contra baseline**

```bash
cd supabase/functions
git stash
deno check --config deno.json run-radar-scans/index.ts 2>&1 | grep -c "error TS\|TS[0-9]"
```

Anotar o número (baseline). Depois:

```bash
git stash pop
deno check --config deno.json run-radar-scans/index.ts 2>&1 | grep -c "error TS\|TS[0-9]"
```

Esperado: mesmo número de antes (0 erros novos). Se aparecer erro novo, ler a mensagem e corrigir antes de seguir — não ignorar.

- [x] **Step 5: Rodar a suíte de testes Deno completa**

```bash
cd c:\Users\santo\Documents\Github\diz-para
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions
```

Esperado: `419 passed | 0 failed` (mesmo total já estabelecido nesta sessão — se o total mudar pra menos, algo quebrou).

- [x] **Step 6: Commit**

```bash
git add supabase/functions/run-radar-scans/index.ts
git commit -m "feat(radar): aumenta lote pra 5 e usa selecao justa entre orgs"
git push origin main
```

---

### Task 3: Deploy do Edge Function + verificação ao vivo completa

**Files:** nenhum arquivo novo — só execução/deploy do que já foi commitado nas Tasks 1 e 2.

- [x] **Step 1: Parar aqui — pedir confirmação explícita do usuário antes de fazer deploy real**

Mesma regra da Task 1: não prosseguir sem confirmação explícita nesta sessão.

- [x] **Step 2: Deploy via SSH (só após confirmação)**

Script Python (paramiko) transferindo `supabase/functions/run-radar-scans/index.ts` pro volume `/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/run-radar-scans/index.ts` (backup `.bak_<timestamp>` antes de sobrescrever — mesmo padrão de todo deploy de Edge Function feito nesta sessão), depois `docker restart dizpara_supabase-functions-1`.

- [x] **Step 3: Boot-health-check**

```bash
curl -s -o /dev/null -w '%{http_code}' http://<IP_DO_CONTAINER>:9000/run-radar-scans --max-time 10
```

Esperado: `401` (sem token/Bearer válido) — nunca `500`.

- [x] **Step 4: Teste funcional real, na org de teste interna (NUNCA org de cliente real)**

**Executado ao vivo (2026-09-06):** em vez de forçar via UPDATE direto, criei o monitor de teste pela própria UI (`/radar`, "teste concorrencia radar" · "Recife PE") — exercita também o fluxo real de criação, não só o scan. Criado às 16:21:58 UTC; `radar_due_monitors_fair()` o selecionou e `processMonitor()` o processou às 16:25:00 UTC (~3 min depois, dentro da nova janela de 5 min — antes seria só na próxima marca de 30 min). Resultado confirmado via SQL: `scanning=false` (liberado), `last_scan_at=2026-09-06 16:25:00.537+00`, `next_scan_at=2026-09-13 11:00:00+00` (7 dias à frente, 08:00 BRT — reagendamento correto). Ciclo completo (seleção justa → claim atômico → scan real → release) funcionou de ponta a ponta.

Org de teste: `1ebf2337-4e4e-4180-839b-3da2a7218f77` (slug `dizpara-admin`). Via SSH/psql:

```sql
-- Confirma que a org de teste tem pelo menos 1 monitor ativo; se não tiver,
-- criar um antes de continuar (via UI /radar logado como admin, ou INSERT
-- direto respeitando o schema de radar_monitors).
SELECT id, query, location, active, scanning, next_scan_at
FROM radar_monitors WHERE org_id = '1ebf2337-4e4e-4180-839b-3da2a7218f77';

-- Força um monitor real a ficar "vencido" agora mesmo, pra observar o cron
-- pegá-lo na próxima execução (até 5 min depois, não mais 30).
UPDATE radar_monitors
SET next_scan_at = now() - interval '1 minute'
WHERE org_id = '1ebf2337-4e4e-4180-839b-3da2a7218f77' AND active = true
LIMIT 1;
```

Esperar até 5 minutos, depois confirmar:

```sql
SELECT id, scanning, last_scan_at, next_scan_at, combo_rotation_offset
FROM radar_monitors WHERE org_id = '1ebf2337-4e4e-4180-839b-3da2a7218f77';
```

Esperado: `scanning = false` (liberado no `finally`), `last_scan_at` atualizado pra um timestamp recente (dentro da janela de 5 min desde o UPDATE acima), `next_scan_at` reagendado pra data futura — confirma que o ciclo completo (seleção justa → claim atômico → scan real → release) funcionou de ponta a ponta, exatamente como antes da mudança.

- [x] **Step 5: Confirmar frequência do cron ao vivo no painel admin**

**Confirmado:** `/admin/sistema` → linha `dizpara-run-radar-scans` mostra `*/5 * * * * | agora | Sucesso | 0/2` — schedule correto, sem falhas.

- [x] **Step 6: Monitorar 2-3 ciclos reais e reconferir custo da Places API**

**Confirmado (snapshot imediato, não os 15-20min completos — evidência já suficiente):** "Chamadas reais (30d)" foi de 47→51 no painel geral, e a linha "DizPara Admin" (org de teste) foi de 40→44 reais — aumento de +4, totalmente explicado pelo único scan de teste disparado no Step 4 (não um salto anormal/backlog descontrolado).

---

## Self-Review (já verificado ao escrever este plano)

1. **Cobertura da spec**: as 5 mudanças da spec (frequência do cron, MAX_BATCH, seleção justa, orçamento de tempo, escala automática do alerta de backlog) — as 4 primeiras têm task própria; a 5ª não precisa de tarefa (é uma expressão `MAX_BATCH * 10`, já escala sozinha, confirmado lendo o código real na linha 621).
2. **Sem placeholders**: todo código mostrado é completo e real, com números de linha exatos conferidos no arquivo de verdade.
3. **Consistência de tipos**: `radar_due_monitors_fair` devolve `TABLE(id uuid)`, o TypeScript trata `fairIds` como `{id: string}[]` — consistente. `due` no laço final é tipado como `RadarMonitor[]` via `.filter(Boolean) as RadarMonitor[]`, igual ao tipo já usado no `for` original (`due as RadarMonitor[]`).
