# Resumo Pós-Campanha — Fase 10: Notificação de Conclusão Mais Rica — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enriquecer o texto da notificação "Campanha finalizada" (que hoje só diz quantos envios/falhas) com duração da campanha e taxa de entrega, nos 3 pontos que já disparam essa notificação — sem criar evento novo, tabela nova, ou mudar o disparo de envio real.

**Architecture:** Uma função pura testável `buildCompletionMessageBody(...)` em `supabase/functions/_shared/campaign-completion-message.ts` (Deno, com `Deno.test`, mesma convenção já usada em `_shared/cap-jitter.ts`/`cap-jitter.test.ts`) substitui a montagem de string ad-hoc já existente em 5 pontos de 3 Edge Functions: `send-whatsapp/index.ts::insertCompletionNotification` (1 função helper, chamada em 6 lugares — só ela precisa mudar), `send-email/index.ts` (3 pontos inline), `advance-sequence/index.ts` (1 ponto inline).

**Tech Stack:** Deno, TypeScript, `Deno.test` + `https://deno.land/std@0.224.0/assert/mod.ts` (mesma versão já usada no projeto).

## Global Constraints

- **Nenhum evento novo, nenhuma tabela nova, nenhuma migration.** Só a string do campo `body` do INSERT em `notifications` muda de formato.
- **Nenhuma mudança na lógica de disparo de envio real** (Evolution API / SMTP) — só no texto montado DEPOIS que a campanha já foi marcada `concluida`.
- **Arquivos críticos**: `send-whatsapp/index.ts` e `send-email/index.ts` exigem revisão em modelo mais capaz (opus) antes do deploy, mesma disciplina já usada em fases anteriores desta sessão para esses dois arquivos.
- **Deploy do `_shared/campaign-completion-message.ts` TEM que acontecer no mesmo deploy que as 3 Edge Functions que o importam** — armadilha já documentada nesta sessão (deployar um `_shared` novo numa fase e as functions que o usam só numa fase posterior quebra em produção com 500 "Module not found"). Aqui as duas coisas são a mesma fase, mesmo deploy.
- **Nunca disparar campanha real para leads reais para testar.** Verificação via SSH/psql usando o "caminho de conclusão sem pendências" (uma campanha de teste cujo os `campaign_recipients` já estão todos em status terminal desde o início — a Edge Function, ao ser chamada, não envia nada de verdade, só detecta 0 pendentes e dispara a notificação de conclusão). Dados de teste removidos ao final (Task 6).

---

### Task 1: `_shared/campaign-completion-message.ts` — função pura + testes Deno

**Files:**
- Create: `supabase/functions/_shared/campaign-completion-message.ts`
- Test: `supabase/functions/_shared/campaign-completion-message.test.ts`

**Interfaces:**
- Produces: `formatCompletionDuration(ms: number): string`, `CompletionMessageInput` (interface), `buildCompletionMessageBody(input: CompletionMessageInput): string`. Consumidas pelas Tasks 2-4.

- [ ] **Step 1: Escrever os testes (falhando)**

Crie `supabase/functions/_shared/campaign-completion-message.test.ts`:

```typescript
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { formatCompletionDuration, buildCompletionMessageBody } from './campaign-completion-message.ts'

Deno.test('formatCompletionDuration - minutos', () => {
  assertEquals(formatCompletionDuration(15 * 60_000), '15min')
})

Deno.test('formatCompletionDuration - horas e minutos', () => {
  assertEquals(formatCompletionDuration(90 * 60_000), '1h30min')
})

Deno.test('formatCompletionDuration - horas exatas, sem minutos', () => {
  assertEquals(formatCompletionDuration(120 * 60_000), '2h')
})

Deno.test('formatCompletionDuration - dias e horas', () => {
  assertEquals(formatCompletionDuration((25 * 60 + 30) * 60_000), '1 dia e 1h')
})

Deno.test('formatCompletionDuration - dias exatos, sem horas', () => {
  assertEquals(formatCompletionDuration(48 * 60 * 60_000), '2 dias')
})

Deno.test('formatCompletionDuration - zero ou negativo retorna —', () => {
  assertEquals(formatCompletionDuration(0), '—')
  assertEquals(formatCompletionDuration(-1000), '—')
})

Deno.test('buildCompletionMessageBody - caso completo (sucesso, com dispatcher, com duração)', () => {
  const startedAt = new Date(Date.now() - 90 * 60_000).toISOString()
  const body = buildCompletionMessageBody({
    sent: 100, total: 100, failed: 0, startedAt, dispatcherName: 'Ana', unit: 'mensagens',
  })
  assertEquals(body, '100 de 100 mensagens enviados com sucesso · disparada por Ana · duração 1h30min · 100% de entrega.')
})

Deno.test('buildCompletionMessageBody - com falhas', () => {
  const startedAt = new Date(Date.now() - 60 * 60_000).toISOString()
  const body = buildCompletionMessageBody({
    sent: 80, total: 100, failed: 20, startedAt, dispatcherName: null, unit: 'e-mails',
  })
  assertEquals(body, '80 de 100 e-mails enviados · 20 falhas · duração 1h · 80% de entrega.')
})

Deno.test('buildCompletionMessageBody - 1 falha usa singular', () => {
  const body = buildCompletionMessageBody({
    sent: 9, total: 10, failed: 1, startedAt: null, dispatcherName: null, unit: 'mensagens',
  })
  assertEquals(body, '9 de 10 mensagens enviados · 1 falha · 90% de entrega.')
})

Deno.test('buildCompletionMessageBody - sem startedAt omite a duração', () => {
  const body = buildCompletionMessageBody({
    sent: 5, total: 5, failed: 0, startedAt: null, dispatcherName: null, unit: 'mensagens',
  })
  assertEquals(body, '5 de 5 mensagens enviados com sucesso · 100% de entrega.')
})

Deno.test('buildCompletionMessageBody - total 0 não divide por zero', () => {
  const body = buildCompletionMessageBody({
    sent: 0, total: 0, failed: 0, startedAt: null, dispatcherName: null, unit: 'mensagens',
  })
  assertEquals(body, '0 de 0 mensagens enviados com sucesso · 0% de entrega.')
})

Deno.test('buildCompletionMessageBody - prefix (sequência)', () => {
  const body = buildCompletionMessageBody({
    sent: 3, total: 3, failed: 0, startedAt: null, dispatcherName: null, unit: 'envios', prefix: 'Sequência concluída',
  })
  assertEquals(body, 'Sequência concluída: 3 de 3 envios enviados com sucesso · 100% de entrega.')
})
```

- [ ] **Step 2: Rodar os testes e confirmar que falham**

Run: `deno test --no-check supabase/functions/_shared/campaign-completion-message.test.ts`
Expected: FAIL — módulo `./campaign-completion-message.ts` não existe.

- [ ] **Step 3: Implementar `supabase/functions/_shared/campaign-completion-message.ts`**

```typescript
/**
 * Formata duração em ms no mesmo estilo já usado no frontend
 * (src/components/campaigns/CampaignSummaryCard.tsx::formatDuration) —
 * mantido separado aqui porque Edge Functions (Deno) não compartilham
 * bundle com o frontend (Vite).
 */
export function formatCompletionDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const totalMinutes = Math.round(ms / 60_000)
  const days = Math.floor(totalMinutes / 1440)
  const hours = Math.floor((totalMinutes % 1440) / 60)
  const minutes = totalMinutes % 60
  if (days > 0) return `${days} dia${days > 1 ? 's' : ''}${hours > 0 ? ` e ${hours}h` : ''}`
  if (hours > 0) return `${hours}h${minutes > 0 ? `${minutes}min` : ''}`
  return `${minutes}min`
}

export interface CompletionMessageInput {
  sent: number
  total: number
  failed: number
  startedAt: string | null
  dispatcherName?: string | null
  unit: string
  prefix?: string
}

/**
 * Monta o corpo da notificação "Campanha finalizada", enriquecido com
 * duração (started_at até agora — o momento da chamada É o momento de
 * conclusão, completed_at acabou de ser gravado como now() por quem chama
 * esta função) e taxa de entrega. Usada pelos 3 pontos do sistema que
 * disparam essa notificação: send-whatsapp, send-email, advance-sequence.
 */
export function buildCompletionMessageBody(input: CompletionMessageInput): string {
  const { sent, total, failed, startedAt, dispatcherName, unit, prefix } = input
  const failNote = failed > 0 ? ` · ${failed} falha${failed > 1 ? 's' : ''}` : ' com sucesso'
  const byNote = dispatcherName ? ` · disparada por ${dispatcherName}` : ''
  const deliveryRatePct = total > 0 ? Math.round((sent / total) * 100) : 0
  const startedMs = startedAt ? new Date(startedAt).getTime() : NaN
  const durationText = Number.isFinite(startedMs) ? formatCompletionDuration(Date.now() - startedMs) : null
  const durationNote = durationText ? ` · duração ${durationText}` : ''
  const prefixText = prefix ? `${prefix}: ` : ''
  return `${prefixText}${sent} de ${total} ${unit} enviados${failNote}${byNote}${durationNote} · ${deliveryRatePct}% de entrega.`
}
```

- [ ] **Step 4: Rodar os testes e confirmar que passam**

Run: `deno test --no-check supabase/functions/_shared/campaign-completion-message.test.ts`
Expected: PASS — 11/11 testes. (Se o teste de duração com `startedAt` relativo a `Date.now()` for flaky por arredondamento, ajuste a tolerância do teste, não a implementação — o comportamento esperado é `Math.round`.)

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/campaign-completion-message.ts supabase/functions/_shared/campaign-completion-message.test.ts
git commit -m "feat(campaign-summary): funcao pura buildCompletionMessageBody (duracao + taxa de entrega)"
```

---

### Task 2: Integrar em `send-whatsapp/index.ts`

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts`

**Interfaces:**
- Consumes: `buildCompletionMessageBody` (Task 1).

- [ ] **Step 1: Import**

No topo do arquivo, junto aos outros imports de `_shared` já existentes (procure `from '../_shared/`), adicione:

```typescript
import { buildCompletionMessageBody } from '../_shared/campaign-completion-message.ts'
```

- [ ] **Step 2: Atualizar `insertCompletionNotification`**

Encontre (linha 180-200):

```typescript
async function insertCompletionNotification(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  campaign: { id: string; org_id: string; name: string; total_recipients: number },
  sent: number,
  failed: number,
  dispatcherName = '',
) {
  const type = failed > 0 ? 'warning' : 'success'
  const total = campaign.total_recipients ?? sent + failed
  const failNote = failed > 0 ? ` · ${failed} falha${failed > 1 ? 's' : ''}` : ' com sucesso'
  const byNote = dispatcherName ? ` · disparada por ${dispatcherName}` : ''

  await supabase.from('notifications').insert({
    org_id: campaign.org_id,
    title: `Campanha "${campaign.name}" finalizada`,
    body: `${sent} de ${total} mensagens enviadas${failNote}${byNote}.`,
    type,
    link: `/campaigns/${campaign.id}`,
  })
}
```

Troque por:

```typescript
async function insertCompletionNotification(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  campaign: { id: string; org_id: string; name: string; total_recipients: number; started_at: string | null },
  sent: number,
  failed: number,
  dispatcherName = '',
) {
  const type = failed > 0 ? 'warning' : 'success'
  const total = campaign.total_recipients ?? sent + failed

  await supabase.from('notifications').insert({
    org_id: campaign.org_id,
    title: `Campanha "${campaign.name}" finalizada`,
    body: buildCompletionMessageBody({
      sent, total, failed,
      startedAt: campaign.started_at,
      dispatcherName,
      unit: 'mensagens',
    }),
    type,
    link: `/campaigns/${campaign.id}`,
  })
}
```

**IMPORTANTE**: `campaign` já é passado como o objeto completo (`select('*', ...)`, linha ~298) em todos os 6 pontos que chamam `insertCompletionNotification` — `campaign.started_at` já existe em runtime, só o *tipo* da assinatura da função precisava declarar o campo. Não altere nenhum dos 6 pontos de chamada (eles continuam passando `campaign` como já fazem) — só a assinatura e o corpo da função `insertCompletionNotification` mudam.

- [ ] **Step 3: `deno check` (ou equivalente disponível)**

Run: `deno check --no-lock supabase/functions/send-whatsapp/index.ts`
Expected: sem erros novos relacionados a esta mudança (avisos pré-existentes de outras partes do arquivo, se houver, não são desta task).

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "feat(campaign-summary): enriquece notificacao de conclusao em send-whatsapp (duracao + taxa de entrega)"
```

---

### Task 3: Integrar em `send-email/index.ts`

**Files:**
- Modify: `supabase/functions/send-email/index.ts`

**Interfaces:**
- Consumes: `buildCompletionMessageBody` (Task 1).

- [ ] **Step 1: Import**

Junto aos outros imports de `_shared`, adicione:

```typescript
import { buildCompletionMessageBody } from '../_shared/campaign-completion-message.ts'
```

- [ ] **Step 2: Ponto 1 (linha ~518-536, campanha simples finalizando via `stillPending === 0`)**

Encontre:

```typescript
          const totalSent = finalCampaign?.sent_count ?? 0
          const totalFailed = finalCampaign?.failed_count ?? 0
          const totalRecipients = finalCampaign?.total_recipients ?? totalSent + totalFailed
          const failNote = totalFailed > 0 ? ` · ${totalFailed} falha${totalFailed > 1 ? 's' : ''}` : ' com sucesso'

          const dispatcherNote = dispatcherName ? ` · disparada por ${dispatcherName}` : ''
          await supabase.from('notifications').insert({
            org_id: campaign.org_id,
            title: `Campanha "${campaign.name}" finalizada`,
            body: `${totalSent} de ${totalRecipients} e-mails enviados${failNote}${dispatcherNote}.`,
            type: totalFailed > 0 ? 'warning' : 'success',
            link: `/campaigns/${campaign.id}`,
          })
```

Troque por:

```typescript
          const totalSent = finalCampaign?.sent_count ?? 0
          const totalFailed = finalCampaign?.failed_count ?? 0
          const totalRecipients = finalCampaign?.total_recipients ?? totalSent + totalFailed

          await supabase.from('notifications').insert({
            org_id: campaign.org_id,
            title: `Campanha "${campaign.name}" finalizada`,
            body: buildCompletionMessageBody({
              sent: totalSent, total: totalRecipients, failed: totalFailed,
              startedAt: campaign.started_at, dispatcherName, unit: 'e-mails',
            }),
            type: totalFailed > 0 ? 'warning' : 'success',
            link: `/campaigns/${campaign.id}`,
          })
```

- [ ] **Step 3: Ponto 2 (linha ~918-929, ramo `!step_id`)**

Encontre:

```typescript
    const totalSent = finalCampaign?.sent_count ?? sent
    const totalFailed = finalCampaign?.failed_count ?? failed
    const totalRecipients = finalCampaign?.total_recipients ?? totalSent + totalFailed
    const failNote = totalFailed > 0 ? ` · ${totalFailed} falha${totalFailed > 1 ? 's' : ''}` : ' com sucesso'
    const byNote = dispatcherName ? ` · disparada por ${dispatcherName}` : ''
    await supabase.from('notifications').insert({
      org_id: campaign.org_id,
      title: `Campanha "${campaign.name}" finalizada`,
      body: `${totalSent} de ${totalRecipients} e-mails enviados${failNote}${byNote}.`,
      type: totalFailed > 0 ? 'warning' : 'success',
      link: `/campaigns/${campaign.id}`,
    })
```

Troque por:

```typescript
    const totalSent = finalCampaign?.sent_count ?? sent
    const totalFailed = finalCampaign?.failed_count ?? failed
    const totalRecipients = finalCampaign?.total_recipients ?? totalSent + totalFailed
    await supabase.from('notifications').insert({
      org_id: campaign.org_id,
      title: `Campanha "${campaign.name}" finalizada`,
      body: buildCompletionMessageBody({
        sent: totalSent, total: totalRecipients, failed: totalFailed,
        startedAt: campaign.started_at, dispatcherName, unit: 'e-mails',
      }),
      type: totalFailed > 0 ? 'warning' : 'success',
      link: `/campaigns/${campaign.id}`,
    })
```

- [ ] **Step 4: Ponto 3 (linha ~956-980, ramo de sequência `pendingOrRunning === 0`)**

Encontre:

```typescript
      const { data: finalCampaign } = await supabase
        .from('campaigns')
        .select('name, org_id, sent_count, failed_count, total_recipients')
        .eq('id', campaign_id)
        .single()
```

Troque por (adiciona `started_at` ao select — este `finalCampaign` NÃO tem o mesmo `campaign` externo com `started_at` fácil de reaproveitar, porque o resto do bloco usa `finalCampaign.name`/`finalCampaign.org_id`, não `campaign.name`):

```typescript
      const { data: finalCampaign } = await supabase
        .from('campaigns')
        .select('name, org_id, sent_count, failed_count, total_recipients, started_at')
        .eq('id', campaign_id)
        .single()
```

Encontre (mais abaixo, dentro do `if (finalCampaign) {`):

```typescript
      if (finalCampaign) {
        const totalSent = finalCampaign.sent_count ?? 0
        const totalFailed = finalCampaign.failed_count ?? 0
        const totalRecipients = finalCampaign.total_recipients ?? totalSent + totalFailed
        const failNote = totalFailed > 0 ? ` · ${totalFailed} falha${totalFailed > 1 ? 's' : ''}` : ' com sucesso'
        const byNote = dispatcherName ? ` · disparada por ${dispatcherName}` : ''
        await supabase.from('notifications').insert({
          org_id: finalCampaign.org_id,
          title: `Campanha "${finalCampaign.name}" finalizada`,
          body: `Sequência concluída: ${totalSent} de ${totalRecipients} envios${failNote}${byNote}.`,
          type: totalFailed > 0 ? 'warning' : 'success',
          link: `/campaigns/${campaign_id}`,
        })
      }
```

Troque por:

```typescript
      if (finalCampaign) {
        const totalSent = finalCampaign.sent_count ?? 0
        const totalFailed = finalCampaign.failed_count ?? 0
        const totalRecipients = finalCampaign.total_recipients ?? totalSent + totalFailed
        await supabase.from('notifications').insert({
          org_id: finalCampaign.org_id,
          title: `Campanha "${finalCampaign.name}" finalizada`,
          body: buildCompletionMessageBody({
            sent: totalSent, total: totalRecipients, failed: totalFailed,
            startedAt: finalCampaign.started_at, dispatcherName, unit: 'envios',
            prefix: 'Sequência concluída',
          }),
          type: totalFailed > 0 ? 'warning' : 'success',
          link: `/campaigns/${campaign_id}`,
        })
      }
```

**IMPORTANTE**: só os 3 pontos acima (mais o import do Step 1). Não altere a notificação de pausa por limite diário (linha ~396-401), a de circuit-breaker (linha ~770-775), a de rate limit (linha ~820-825), ou a de alta taxa de falhas (linha ~846-851) — nenhuma delas é a notificação de conclusão, ficam como estão.

- [ ] **Step 5: `deno check`**

Run: `deno check --no-lock supabase/functions/send-email/index.ts`
Expected: sem erros novos relacionados a esta mudança.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/send-email/index.ts
git commit -m "feat(campaign-summary): enriquece notificacao de conclusao em send-email (duracao + taxa de entrega)"
```

---

### Task 4: Integrar em `advance-sequence/index.ts`

**Files:**
- Modify: `supabase/functions/advance-sequence/index.ts`

**Interfaces:**
- Consumes: `buildCompletionMessageBody` (Task 1).

- [ ] **Step 1: Import**

Junto aos outros imports de `_shared`, adicione:

```typescript
import { buildCompletionMessageBody } from '../_shared/campaign-completion-message.ts'
```

- [ ] **Step 2: Atualizar o select de `finalCampaign` e o corpo da notificação**

Encontre (linha ~292-296):

```typescript
      const { data: finalCampaign } = await supabase
        .from('campaigns')
        .select('name, org_id, sent_count, failed_count, total_recipients')
        .eq('id', step.campaign_id)
        .single()
```

Troque por:

```typescript
      const { data: finalCampaign } = await supabase
        .from('campaigns')
        .select('name, org_id, sent_count, failed_count, total_recipients, started_at')
        .eq('id', step.campaign_id)
        .single()
```

Encontre (linha ~304-316):

```typescript
      if (finalCampaign) {
        const totalSent = finalCampaign.sent_count ?? 0
        const totalFailed = finalCampaign.failed_count ?? 0
        const totalRecipients = finalCampaign.total_recipients ?? totalSent + totalFailed
        const failNote = totalFailed > 0 ? ` · ${totalFailed} falha${totalFailed > 1 ? 's' : ''}` : ' com sucesso'
        await supabase.from('notifications').insert({
          org_id: finalCampaign.org_id,
          title: `Campanha "${finalCampaign.name}" finalizada`,
          body: `Sequência concluída: ${totalSent} de ${totalRecipients} envios${failNote}.`,
          type: totalFailed > 0 ? 'warning' : 'success',
          link: `/campaigns/${step.campaign_id}`,
        })
      }
```

Troque por:

```typescript
      if (finalCampaign) {
        const totalSent = finalCampaign.sent_count ?? 0
        const totalFailed = finalCampaign.failed_count ?? 0
        const totalRecipients = finalCampaign.total_recipients ?? totalSent + totalFailed
        await supabase.from('notifications').insert({
          org_id: finalCampaign.org_id,
          title: `Campanha "${finalCampaign.name}" finalizada`,
          body: buildCompletionMessageBody({
            sent: totalSent, total: totalRecipients, failed: totalFailed,
            startedAt: finalCampaign.started_at, dispatcherName: null, unit: 'envios',
            prefix: 'Sequência concluída',
          }),
          type: totalFailed > 0 ? 'warning' : 'success',
          link: `/campaigns/${step.campaign_id}`,
        })
      }
```

(`advance-sequence/index.ts` não tem variável `dispatcherName` em nenhum lugar do arquivo — passe `null` explicitamente, não invente uma busca nova por quem disparou.)

**IMPORTANTE**: não altere a notificação de erro por retry esgotado (linha ~230-236, `Erro na campanha "..."`) — não é a notificação de conclusão.

- [ ] **Step 3: `deno check`**

Run: `deno check --no-lock supabase/functions/advance-sequence/index.ts`
Expected: sem erros novos.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/advance-sequence/index.ts
git commit -m "feat(campaign-summary): enriquece notificacao de conclusao em advance-sequence (duracao + taxa de entrega)"
```

---

### Task 5: Revisão (opus para send-whatsapp/send-email) + deploy + verificação funcional sem envio real

**Files:**
- Nenhum arquivo novo.

- [ ] **Step 1: Revisão opus de `send-whatsapp/index.ts` e `send-email/index.ts`**

Dispatch de revisor em modelo opus (mesma disciplina desta sessão para esses 2 arquivos críticos). Confirmar: (a) a lógica de envio real (chamadas à Evolution API / SMTP) não foi tocada — só o texto pós-conclusão; (b) todos os pontos de chamada de `insertCompletionNotification`/`buildCompletionMessageBody` recebem os valores corretos (não trocar `sent`/`total`/`failed`, não quebrar o `dispatcherName` já calculado); (c) `campaign.started_at` está sempre disponível no escopo onde é lido (nenhum acesso a variável fora de escopo); (d) nenhuma outra notificação (pausa, circuit-breaker, rate-limit, alta taxa de falha) foi alterada por engano.

- [ ] **Step 2: Revisão sonnet de `advance-sequence/index.ts` e `_shared/campaign-completion-message.ts`**

Confirmar: (a) a função pura está correta e sem edge case de divisão por zero; (b) o select de `finalCampaign` inclui `started_at`; (c) `dispatcherName: null` é intencional (não existe no arquivo) e não quebra a assinatura de `buildCompletionMessageBody` (`dispatcherName?: string | null`, opcional).

- [ ] **Step 3: Confirmar com o usuário antes do deploy real (SSH, self-hosted)**

Deploy manual via SSH/SFTP dos 4 arquivos: `supabase/functions/_shared/campaign-completion-message.ts` (arquivo NOVO — checar que o diretório remoto `_shared/` recebe ele, senão as 3 functions quebram com 500 "Module not found"), `supabase/functions/send-whatsapp/index.ts`, `supabase/functions/send-email/index.ts`, `supabase/functions/advance-sequence/index.ts`. Restart do container `functions` (`docker compose -p dizpara_supabase ... restart functions`, mesmo comando já usado em fases anteriores desta sessão).

- [ ] **Step 4: Verificação funcional sem enviar nenhuma mensagem real**

No org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77`, via SSH/psql:
1. Criar uma campanha WhatsApp de teste com `status='enviando'`, `started_at` = algum timestamp passado (ex.: `now() - interval '2 hours'`), e `campaign_recipients` cujo status já são TODOS terminais (`'enviado'`/`'falhou'`, nenhum `'pendente'`/`'processando'`) desde a criação — isso faz a Edge Function, quando chamada, cair direto no branch "0 pendentes → concluir campanha" SEM tentar enviar nenhuma mensagem de verdade.
2. Chamar `send-whatsapp` via HTTP (`POST` com `{campaign_id}` e o header de autenticação de service role, mesmo padrão usado em fases anteriores desta sessão para smoke tests de Edge Function) e confirmar que a resposta não indica erro.
3. Consultar `SELECT body FROM notifications WHERE link = '/campaigns/<id>' ORDER BY created_at DESC LIMIT 1;` e confirmar que o texto contém a duração (ex.: "duração 2h") e a taxa de entrega (ex.: "% de entrega") — não só a contagem de envios/falhas como antes.
4. Repetir o mesmo teste (campanha + recipients já terminais) para `send-email` (campanha de canal `email`) e confirmar a mesma coisa.
5. Remover toda a campanha/recipients de teste ao final.

(`advance-sequence` fica coberto pelos testes unitários `Deno.test` da Task 1 + revisão de código — replicar o mesmo tipo de teste "sem envio real" para uma campanha de sequência exigiria montar `campaign_steps` também; dado que a lógica de montagem do texto é a MESMA função `buildCompletionMessageBody` já testada e usada com sucesso nos dois testes end-to-end de `send-whatsapp`/`send-email`, os testes unitários + a revisão de código já dão confiança suficiente sem precisar reproduzir o cenário completo de sequência.)

- [ ] **Step 5: Registrar no ledger**

```
## Resumo Pós-Campanha — Fase 10 (Notificação de conclusão mais rica)
Task 1: complete (commit <hash>) - buildCompletionMessageBody (funcao pura, TDD, 11 testes Deno)
Task 2: complete (commit <hash>) - integra em send-whatsapp/index.ts
Task 3: complete (commit <hash>) - integra em send-email/index.ts (3 pontos)
Task 4: complete (commit <hash>) - integra em advance-sequence/index.ts
Task 5: complete - revisao opus (send-whatsapp/send-email) + sonnet (advance-sequence/_shared), deploy real via SSH, verificado sem envio real (send-whatsapp + send-email)
FASE 10: 5/5 tasks completas.

PROJETO "RESUMO PÓS-CAMPANHA": 10/10 FASES COMPLETAS.
```

## Self-Review

**Cobertura:** o item 11 do plano mestre ("notificação de conclusão mais rica") é cobrido pelas 5 tasks: função pura compartilhada (Task 1), os 3 pontos de integração (Tasks 2-4), revisão+deploy+verificação (Task 5).

**Placeholders:** nenhum — os 11 testes Deno da Task 1 e todos os antes/depois de código das Tasks 2-4 estão escritos por extenso, extraídos por leitura direta dos 3 arquivos reais nesta sessão de planejamento.

**Consistência de tipos:** `CompletionMessageInput`/`buildCompletionMessageBody` (Task 1) são usados identicamente nas 3 integrações — mesmos nomes de campo (`sent`, `total`, `failed`, `startedAt`, `dispatcherName`, `unit`, `prefix`), sem redefinição divergente.

**Risco da armadilha de `_shared` já documentada nesta sessão**: mitigado explicitamente na Task 5 Step 3 — o deploy do `_shared/campaign-completion-message.ts` está no MESMO passo de deploy que as 3 Edge Functions que o importam, não em fase separada.
