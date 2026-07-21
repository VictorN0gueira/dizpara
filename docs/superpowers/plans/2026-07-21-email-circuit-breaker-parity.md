# Observabilidade de Campanhas — Fase 2: Paridade de Circuit Breaker no E-mail — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar ao backend de e-mail (`send-email/index.ts`) o mesmo circuit breaker de falhas consecutivas que o WhatsApp já tem — hoje uma conta SMTP quebrada (credencial revogada, IP bloqueado) causa falha atrás de falha sem nunca pausar a campanha, diferente do WhatsApp que já se protege disso.

**Architecture:** Réplica exata da lógica já existente em `send-whatsapp/index.ts` (contador `consecutive_failures` persistido na própria linha de `campaigns`, incrementado a cada falha real de envio dentro do loop, resetado a cada sucesso, e ao atingir o limite de 5 a campanha é pausada com `pause_reason='error'` e a função retorna imediatamente — sem deixar o fluxo normal de reagendamento (`scheduleNextBatch`) rodar contra uma conta já quebrada). Nenhuma migration nova (a coluna já existe desde `117_campaign_circuit_breaker.sql`) e nenhuma mudança na RPC `resume_campaign()` (já trata `pause_reason='error'` de forma independente de canal).

**Tech Stack:** Deno (Edge Function `send-email`), PostgreSQL (verificação da RPC existente).

## Global Constraints

- Nunca disparar campanha real para leads reais — qualquer teste funcional usa apenas dados de teste (org `1ebf2337-4e4e-4180-839b-3da2a7218f77`, já usado nesta sessão), removidos ao final.
- Deploy de Edge Functions no self-hosted é 100% manual via SSH (SFTP + restart do container `functions`) — sem CLI/pipeline. Qualquer deploy real precisa de confirmação explícita do usuário antes de executar.
- Threshold do circuit breaker: `5` (idêntico ao WhatsApp — `CIRCUIT_BREAKER_THRESHOLD = 5` em `send-whatsapp/index.ts:40`). Não inventar um valor diferente para e-mail.
- `pause_reason='error'` ao disparar — mesmo valor usado pelo WhatsApp, já aceito pelo CHECK constraint de `campaigns.pause_reason` (migration `262_engagement_sentinel.sql:46-47`) e já tratado genericamente por `resume_campaign()`.
- Ao disparar o circuit breaker, a função DEVE `return` imediatamente (não `break` seguido de fluxo pós-loop) — isso evita que o código de reagendamento (`scheduleNextBatch`, chamado em `send-email/index.ts:818`) rode contra uma conta já pausada. Mesmo padrão de `send-whatsapp/index.ts:1768-1770`.
- Não adicionar sentinela de engajamento (zero-opens) para e-mail nesta fase — fora de escopo (ver spec, seção "Explicitamente fora deste projeto").
- Não modificar o comportamento de hard-bounce individual (`unsubscribed_reason: 'hard_bounce'`, `send-email/index.ts:698-706`) — é ortogonal ao circuit breaker e já funciona corretamente.

---

### Task 1: Circuit breaker de falhas consecutivas em `send-email/index.ts`

**Files:**
- Modify: `supabase/functions/send-email/index.ts`

**Interfaces:**
- Consumes: coluna `campaigns.consecutive_failures` (já existe, migration `117_campaign_circuit_breaker.sql`); RPC `resume_campaign()` (já existe, sem mudança necessária — ver Task 3).
- Produces: nenhuma interface nova exportada — mudança de comportamento interna à função. A resposta HTTP da função ganha um novo formato possível quando o circuit breaker dispara: `{ sent, failed, aborted: true, reason: 'circuit_breaker', consecutive_failures }` — mesmo shape que `send-whatsapp/index.ts:1768-1770` já retorna.

Este é um **estado único coeso** (contador + reset + trip + persistência), não uma sequência de passos independentes — divida-o em quatro pontos de inserção no mesmo arquivo, todos necessários para o comportamento funcionar, revisados juntos como um único diff.

- [ ] **Step 1: Adicionar a constante do threshold**

Logo após a constante existente na linha ~40 de `send-whatsapp/index.ts` (`const CIRCUIT_BREAKER_THRESHOLD = 5`), procure em `send-email/index.ts` um bom local próximo ao topo do arquivo (junto a outras constantes de configuração, ex: perto de onde `SUPABASE_URL`/`SERVICE_KEY` são lidos, ou logo antes da função `Deno.serve`). Adicione:

```typescript
// Circuit-breaker de saúde da conta SMTP: falhas REAIS de envio consecutivas
// (não desconexão de rede pontual, que já é reportada como erro individual) que
// pausam a campanha. Sinal de credencial revogada, IP bloqueado pelo provedor,
// ou uma sequência de contatos com endereço inválido — continuar só piora a
// reputação da conta. Reseta a cada envio bem-sucedido. Mesmo threshold e
// filosofia do WhatsApp (ver send-whatsapp/index.ts).
const CIRCUIT_BREAKER_THRESHOLD = 5
```

- [ ] **Step 2: Inicializar o contador a partir da campanha**

Em `send-email/index.ts`, imediatamente antes do bloco onde os contadores do lote são declarados (linha 524: `let sent = 0`), adicione a leitura do contador persistido:

```typescript
  // Falhas reais consecutivas (persistido na campanha — sobrevive entre invocações).
  // Circuit-breaker de saúde da conta SMTP.
  let consecFailures = ((campaign as Record<string, unknown>).consecutive_failures as number) ?? 0

  let sent = 0
  let failed = 0
  let rateLimited = false
```

- [ ] **Step 3: Resetar o contador a cada envio bem-sucedido**

Em `send-email/index.ts`, imediatamente depois de `sent++` (linha 677, dentro do bloco de sucesso do `try`), adicione:

```typescript
      sent++

      // Circuit-breaker: envio OK zera a contagem de falhas consecutivas
      if (consecFailures !== 0) {
        consecFailures = 0
        const { error: cbResetErr } = await supabase.from('campaigns').update({ consecutive_failures: 0 }).eq('id', campaign_id)
        if (cbResetErr) console.warn('[send-email] falha ao resetar consecutive_failures:', cbResetErr.message)
      }
    } catch (err) {
```

(A linha `} catch (err) {` já existe no arquivo — este step só insere o bloco de reset entre `sent++` e o `catch` já existentes, sem duplicar a linha do catch.)

- [ ] **Step 4: Incrementar e verificar o threshold após uma falha real (não rate-limit)**

Em `send-email/index.ts`, o bloco de hard-bounce (linhas 698-706) termina o corpo do `catch` para o caminho de falha não-rate-limitada. Adicione o circuit breaker imediatamente depois desse bloco, ainda dentro do mesmo `catch` (antes do fechamento `}` do catch, que hoje é seguido por `await new Promise(r => setTimeout(r, 200))` na linha 709):

```typescript
      // Hard bounce → auto-blacklist so future campaigns skip this lead
      if (classified.kind === 'recipient_inexistent' || classified.kind === 'recipient_blocked') {
        const { error: hbErr } = await supabase.from('leads').update({
          unsubscribed_email: true,
          unsubscribed_at: new Date().toISOString(),
          unsubscribed_reason: 'hard_bounce',
        }).eq('id', recipient.lead_id)
        if (hbErr) console.error('[send-email] falha ao registrar hard bounce — lead pode receber emails futuros:', hbErr.message)
      }

      // ── Circuit-breaker de saúde da conta SMTP ─────────────────────────
      // Falha REAL de envio que não é rate-limit (tratado acima, que já sai do
      // loop com break). Várias seguidas indicam credencial revogada, IP
      // bloqueado pelo provedor, ou config quebrada — não adianta continuar.
      // Pausa antes de piorar a reputação da conta; reseta a cada envio OK.
      consecFailures++
      if (consecFailures >= CIRCUIT_BREAKER_THRESHOLD) {
        await supabase.from('campaigns')
          .update({ status: 'pausada', pause_reason: 'error', consecutive_failures: consecFailures })
          .eq('id', campaign_id)
        await supabase.from('notifications').insert({
          org_id: campaign.org_id,
          title: `Campanha "${campaign.name}" pausada — ${consecFailures} falhas seguidas`,
          body: `Detectamos ${consecFailures} envios falhos consecutivos. Isso costuma indicar problema na configuração da conta de e-mail (credencial revogada, bloqueio do provedor) ou uma sequência de contatos inválidos. Pausamos a campanha por segurança. Verifique a conta em "Conexões"; se estiver tudo certo, use "Retomar". Última falha: ${classified.message}`,
          type: 'warning',
          link: `/campaigns/${campaign_id}`,
        })
        return new Response(JSON.stringify({
          sent, failed, aborted: true, reason: 'circuit_breaker', consecutive_failures: consecFailures,
        }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
      }
      // Persiste a contagem incremental pra próxima invocação enxergar
      await supabase.from('campaigns').update({ consecutive_failures: consecFailures }).eq('id', campaign_id)
    }

    await new Promise(r => setTimeout(r, 200))
  }
```

(As duas últimas linhas mostradas — `await new Promise(...)` e o `}` de fechamento do `for` — já existem no arquivo nas linhas 709-710; este step não as duplica, apenas mostra onde o novo bloco termina em relação a elas.)

- [ ] **Step 5: Rodar `deno check`**

Run: `deno check supabase/functions/send-email/index.ts`
Expected: sem erros de tipo novos (o arquivo já tinha os tipos de `campaign`/`recipient` usados aqui).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/send-email/index.ts
git commit -m "feat(observability): paridade de circuit breaker no email (consecutive_failures)"
```

---

### Task 2: Revisão dedicada (opus) do diff em `send-email/index.ts`

Este arquivo é um dos mais críticos do produto (envio real para leads reais) e a mudança é comportamental, não apenas aditiva — merece revisão isolada, em nível opus, antes de qualquer instrumentação futura (Fase 3) tocar neste mesmo arquivo de novo.

**Files:**
- Nenhum arquivo novo — revisão do diff da Task 1.

- [ ] **Step 1: Dispatch de revisor opus com foco em segurança comportamental**

Pontos que o revisor deve confirmar (mesma lista que a spec e as Global Constraints já definem, para o revisor não precisar adivinhar):
1. O contador só incrementa no caminho de falha REAL de envio (dentro do `catch`, depois do hard-bounce) — nunca nos pré-checks que fazem `continue` antes do `try` (`lead?.status === 'descartado'`, `lead?.unsubscribed_email`, `!lead?.email`).
2. O caminho de `rateLimited` (que já faz `break` e é tratado depois do loop, linhas 733-751) não é afetado pelo circuit breaker — os dois mecanismos são independentes, exatamente como no WhatsApp (rate-limit tem seu próprio pause_reason, circuit breaker tem o dele).
3. O `return` dentro do `catch`, ao disparar, realmente impede que `scheduleNextBatch` (chamado só depois do loop, linha 818) seja invocado nesta invocação.
4. `consecutive_failures` é persistido tanto no caminho de reset (a cada sucesso) quanto no caminho de incremento (a cada falha) — nenhuma invocação futura vai "perder" a contagem por falta de persistência.
5. Nenhuma mudança no comportamento de hard-bounce, `missing_email`, `lead_discarded` ou `unsubscribed_email` — só o circuit breaker foi adicionado.

Reporte veredito de spec compliance (✅/❌) e qualidade (Approved / Issues found).

---

### Task 3: Confirmar que `resume_campaign()` já trata `pause_reason='error'` para e-mail (sem mudança de RPC)

**Files:**
- Nenhum arquivo novo — só verificação via SQL em produção.

**Interfaces:**
- Consumes: RPC `public.resume_campaign(p_id uuid)` (definição atual em `262_engagement_sentinel.sql:53-91`, `CREATE OR REPLACE` — é a versão vigente no banco).

- [ ] **Step 1: Ler a definição atual da RPC**

Confirmar via Read de `supabase/migrations/262_engagement_sentinel.sql` (última migration que fez `CREATE OR REPLACE FUNCTION resume_campaign`) que o corpo da função:
- Lê `status`/`pause_reason`/`sent_count` da campanha, sem filtrar por canal (`channel`) em nenhum ponto.
- No `UPDATE`, sempre limpa `status='enviando'`, `pause_reason=NULL`, `next_batch_at=NULL`, `next_batch_step_id=NULL` — incondicional, para qualquer valor de `pause_reason` (o `CASE WHEN` só afeta as duas colunas do sentinela, que são específicas de `pause_reason='no_engagement'`, irrelevante pra `pause_reason='error'`).

Isso confirma a claim da spec: nenhuma mudança de RPC é necessária para a Fase 2.

- [ ] **Step 2: Verificação funcional real via SQL (org de teste, sem tocar em produção real)**

Via SSH (mesmo padrão paramiko já usado nesta sessão), simular uma campanha de e-mail pausada por circuit breaker e confirmar o estado esperado:

```sql
-- Criar campanha de teste já no estado que o circuit breaker deixaria
INSERT INTO campaigns (org_id, name, channel, status, pause_reason, consecutive_failures, total_recipients, sent_count)
VALUES ('1ebf2337-4e4e-4180-839b-3da2a7218f77', 'TESTE FASE2 CIRCUIT BREAKER', 'email', 'pausada', 'error', 5, 5, 0)
RETURNING id;

SELECT status, pause_reason, consecutive_failures FROM campaigns WHERE name = 'TESTE FASE2 CIRCUIT BREAKER';

-- Limpar
DELETE FROM campaigns WHERE name = 'TESTE FASE2 CIRCUIT BREAKER';
```

**Nota sobre a limitação deste teste**: `resume_campaign()` é `SECURITY DEFINER` mas ainda chama `public.my_org_id()` internamente, que lê o JWT da sessão — psql direto (superuser, sem JWT) não reproduz isso fielmente, então este step só confirma que o estado (`status`/`pause_reason`/`consecutive_failures`) é gravável e legível como esperado, não que a RPC em si retorna 'ok' para esse caso (isso já foi confirmado por leitura de código no Step 1, que é decisivo: a função não faz nenhuma distinção de canal). A forma decisiva de testar a RPC em ação é via a UI real (botão "Retomar"), o que só é prático quando a Fase 4 (frontend) estiver rodando com Playwright contra uma campanha de teste — adicionar isso como item de verificação da Fase 4, não bloquear a Fase 2 por isso.

- [ ] **Step 3: Registrar a limitação e o adiamento no ledger**

Nenhum código pra commitar aqui — apenas anotação no ledger (ver Task 5).

---

### Task 4: Deploy guiado do `send-email/index.ts` atualizado

**Files:**
- Nenhum arquivo novo — deploy manual via SSH, mesmo runbook já usado nesta sessão para `send-whatsapp/index.ts` e `whatsapp-webhook/index.ts`.

**Interfaces:**
- Consumes: Task 1 (arquivo modificado).

- [ ] **Step 1: Confirmar com o usuário antes de tocar em produção**

Este é o mesmo tipo de deploy já feito nesta sessão para o backend do WhatsApp (SFTP do arquivo + restart do container `functions`) — **pedir confirmação explícita antes de executar**, já que `send-email/index.ts` processa envios reais.

- [ ] **Step 2: Enviar o arquivo via SFTP e reiniciar o container**

```bash
# Upload via SFTP (mesmo padrão paramiko já usado nesta sessão) para o caminho
# real das Edge Functions no VPS (confirmar o caminho exato usado no deploy
# anterior do send-whatsapp — documentado em Acessos/Servidor VPS.md)

docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.dizpara-secrets.yml restart functions
```

(Os 3 flags `-f` são obrigatórios — já documentado nesta sessão como requisito pra não perder os secrets manualmente adicionados.)

- [ ] **Step 3: Smoke test — a função ainda responde sem erro de import**

```bash
curl -s -o /dev/null -w "%{http_code}" -X POST https://<host>/functions/v1/send-email
```

Expected: `401` (sem Authorization header, mas isso já prova que a função carregou sem `SyntaxError`/erro de import — mesmo smoke test usado no deploy do WhatsApp).

- [ ] **Step 4: Verificar logs por erro novo**

```bash
docker compose -p dizpara_supabase -f docker-compose.yml -f docker-compose.dizpara-secrets.yml logs functions --tail=50
```

Expected: nenhum erro relacionado a `send-email` além dos já conhecidos e pré-existentes (documentar quais, se algum aparecer, para diferenciar de regressão real).

---

### Task 5: Registrar no ledger de progresso

**Files:**
- Modify: `.superpowers/sdd/progress.md`

- [ ] **Step 1: Adicionar entrada**

```
## Observabilidade de Campanhas — Fase 2 (Paridade de circuit breaker no e-mail)
Task 1: complete (commit <hash>) - consecutive_failures em send-email/index.ts, mesma logica/threshold=5/pause_reason=error do WhatsApp
Task 2: complete (review opus: <Approved/Issues+fix>) - revisao comportamental dedicada
Task 3: complete - resume_campaign() confirmado generico por leitura de codigo (262_engagement_sentinel.sql); teste funcional completo via UI/Playwright adiado para a Fase 4 (limitacao: psql direto nao reproduz JWT de usuario)
Task 4: complete - deploy via SSH (SFTP + restart functions), smoke test 401 limpo, logs sem erro novo
FASE 2: 5/5 tasks completas.
```

- [ ] **Step 2: Commit**

```bash
git add .superpowers/sdd/progress.md
git commit -m "docs(observability): registra conclusao da Fase 2 no ledger"
```

## Self-Review

**Cobertura da spec:** a seção "Paridade de circuit breaker no e-mail" da spec pede exatamente: reusar `consecutive_failures` (Task 1, Step 2/4) ✅, mesmo threshold 5 (Task 1, Step 1) ✅, `pause_reason='error'` (Task 1, Step 4) ✅, sair do loop sem deixar `scheduleNextBatch` rodar (Task 1, Step 4, via `return`) ✅, `resume_campaign()` sem mudança (Task 3) ✅, sentinela de zero-opens fora de escopo (mencionado explicitamente nas Global Constraints, nenhuma task a implementa) ✅.

**Placeholders:** nenhum "TBD" — todo o código dos 4 pontos de inserção (Task 1) é completo e real, com números de linha exatos do arquivo atual.

**Consistência:** `consecFailures` (nome da variável) é usado de forma idêntica em todos os 4 steps da Task 1 — mesmo nome do WhatsApp (`send-whatsapp/index.ts`), sem divergência entre steps. O shape de retorno do circuit breaker (`{ sent, failed, aborted: true, reason: 'circuit_breaker', consecutive_failures }`) é usado uma única vez (Task 1 Step 4) e não referenciado em nenhum outro lugar do plano, então não há risco de inconsistência entre tasks.

**Nota honesta sobre testes:** não existe suite de testes automatizados para `send-email/index.ts` (confirmado via Glob nesta sessão — só os helpers `_shared/*.test.ts` têm testes Deno). A Task 2 (revisão opus) e a leitura de código da Task 3 Step 1 são as verificações primárias desta fase; o teste funcional end-to-end (disparar o circuit breaker de verdade e ver a campanha pausar) é adiado para a Fase 4, quando uma campanha de teste de e-mail poderá ser exercitada via UI real + Playwright — este plano não inventa uma suite de testes que não existe, conforme instruído.
