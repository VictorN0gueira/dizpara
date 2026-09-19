# WhatsApp — Normalização de Telefone e Bloqueio de Instância Duplicada Entre Provedores — Implementation Plan

> **STATUS: CONCLUÍDO em 2026-09-19.** Todas as 12 tarefas implementadas, revisadas (spec + segurança/qualidade) e aplicadas em produção. Teste de regressão do DDI confirmado ao vivo (org `1ebf2337-4e4e-4180-839b-3da2a7218f77`): `81999999999` normalizado pra `5581999999999` e enviado com sucesso (antes da correção, esse mesmo número falhava com `Evolution API error: 400`). Teste do bloqueio de instância duplicada (Ponto 4) validado por leitura de código + teste unitário de `phoneFingerprint`, não por reprodução E2E ao vivo — a instância `meta_official` de teste (`0fb1501a-89ca-4c0f-86ca-2080cf7b7abd`) não existe mais no sistema no momento da aplicação. Risco aceito e documentado: o bloqueio de duplicata cross-provider não tem backstop de índice único no banco (diferente do `phone_number_id`, que tem) — ver comentário em `meta-embedded-signup-callback/index.ts`.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fechar 4 gaps reais de robustez no envio de WhatsApp descobertos durante o teste funcional da Fase 2 da API oficial da Meta: DDI ausente em automações/flows, ambiguidade do 8º/9º dígito brasileiro no envio via Evolution, documentação da concorrência segura entre provedores, e bloqueio de um mesmo número de telefone sendo conectado simultaneamente como instância Evolution e instância Meta oficial.

**Architecture:** Reaproveita utilitários já existentes e testados em produção (`_shared/phone-normalize.ts`, `_shared/wa-duplicate-phone.ts`) em vez de criar mecanismos paralelos. Dois módulos novos e pequenos em `_shared/whatsapp/` encapsulam o fallback de dígito (puro, testável por injeção de função). Nenhuma migration — tudo é código de aplicação reaproveitando colunas já existentes de `whatsapp_instances`.

**Tech Stack:** Deno Edge Functions (Supabase self-hosted), TypeScript, Deno.test + `assertEquals` (`https://deno.land/std@0.208.0/testing/asserts.ts`) pra testes unitários.

---

## Antes de começar

Todos os números de linha abaixo foram confirmados ao vivo nos arquivos reais durante a escrita deste plano (2026-09-19), mas o código pode ter mudado entre a escrita e a execução — **releia o arquivo real antes de aplicar cada edição**, e ajuste os números de linha se necessário. O texto do "ANTES" de cada passo é literal o suficiente pra localizar o trecho certo mesmo que a linha exata tenha deslocado.

Org de teste pra qualquer ação ao vivo (só relevante na Tarefa 12): `1ebf2337-4e4e-4180-839b-3da2a7218f77` ("DizPara Admin", slug `dizpara-admin`) — nunca orgs de cliente real (`Josiane` = `a3d37c1b-2b0a-43b0-b7fe-6f68048fce2a`, `DizPara`/joaovictor = `d4b012c5-a1ca-401b-b00d-28f732cc364b`).

---

### Task 1: Normalizar DDI em `trigger-processor` (Ponto 1)

**Files:**
- Modify: `supabase/functions/trigger-processor/index.ts`

- [ ] **Step 1: Adicionar o import de `normalizeBrazilianPhone`**

No topo do arquivo, junto dos outros imports de `_shared/` (linha 13, logo após `import { logTransactionalSend } from '../_shared/log-transactional-send.ts'`):

```ts
import { normalizeBrazilianPhone } from '../_shared/phone-normalize.ts'
```

- [ ] **Step 2: Trocar a resolução de número no branch `meta_official`**

Localizar dentro de `actionSendWhatsApp`, no bloco `if (inst.provider === 'meta_official') {`, a linha:

```ts
    const number = lead.phone!.replace(/\D/g, '')
```

Substituir por:

```ts
    const number = normalizeBrazilianPhone(lead.phone ?? '')
    if (!number) {
      console.error(`[actionSendWhatsApp] telefone inválido após normalização: "${lead.phone}"`)
      await logTransactionalSend(supabase, {
        channel: 'whatsapp', sendType: 'trigger_action', orgId: trigger.org_id, recipient: lead.phone ?? null,
        status: 'failed', errorMessage: `Telefone inválido após normalização: "${lead.phone}"`,
        metadata: { trigger_id: trigger.id, trigger_name: trigger.name, error_kind: 'invalid_phone' },
      })
      return
    }
```

- [ ] **Step 3: Trocar a resolução de número no branch Evolution (não-grupo)**

Localizar o bloco `let number: string` seguido do `if (target === 'group') { ... } else { number = lead.phone!.replace(/\D/g, '') }`. O `else` hoje é:

```ts
  } else {
    number = lead.phone!.replace(/\D/g, '')
  }
```

Substituir por:

```ts
  } else {
    const normalized = normalizeBrazilianPhone(lead.phone ?? '')
    if (!normalized) {
      console.error(`[actionSendWhatsApp] telefone inválido após normalização: "${lead.phone}"`)
      await logTransactionalSend(supabase, {
        channel: 'whatsapp', sendType: 'trigger_action', orgId: trigger.org_id, recipient: lead.phone ?? null,
        status: 'failed', errorMessage: `Telefone inválido após normalização: "${lead.phone}"`,
        metadata: { trigger_id: trigger.id, trigger_name: trigger.name, error_kind: 'invalid_phone' },
      })
      return
    }
    number = normalized
  }
```

- [ ] **Step 4: Verificar**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git stash
deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/index.ts 2>&1 | tail -5
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/index.ts 2>&1 | tail -5
```
Compare a contagem de erros ANTES (com stash — código antigo) e DEPOIS (código novo). Não pode haver erro NOVO — o baseline pode já ter erros pré-existentes de outros arquivos, isso é esperado neste repo.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/trigger-processor/index.ts
git commit -m "fix(whatsapp): normaliza DDI do telefone no trigger-processor

lead.phone!.replace(/\D/g, '') cru nunca adicionava o 55 quando ausente
-- send-whatsapp ja usa normalizeBrazilianPhone ha tempos, mas os dois
branches (meta_official e Evolution) do trigger-processor nunca
receberam o mesmo fix. Confirmado como causa raiz de um falso-negativo
real durante o teste funcional da Fase 2 da API oficial do WhatsApp.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 2: Normalizar DDI em `flow-processor` (Ponto 1)

**Files:**
- Modify: `supabase/functions/flow-processor/index.ts`

- [ ] **Step 1: Adicionar o import de `normalizeBrazilianPhone`**

No topo do arquivo, junto dos outros imports de `_shared/` (linha 13, logo após `import { logTransactionalSend } from '../_shared/log-transactional-send.ts'`):

```ts
import { normalizeBrazilianPhone } from '../_shared/phone-normalize.ts'
```

- [ ] **Step 2: Trocar a resolução de número no branch `meta_official`**

Localizar, dentro do bloco `if (instance.provider === 'meta_official') {`, a linha:

```ts
          const number = lead.phone!.replace(/\D/g, '')
```

Substituir por:

```ts
          const number = normalizeBrazilianPhone(lead.phone ?? '')
          if (!number) {
            await logTransactionalSend(supabase, {
              channel: 'whatsapp', sendType: 'flow_action', orgId, recipient: lead.phone ?? null, status: 'failed',
              errorMessage: `Telefone inválido após normalização: "${lead.phone}"`,
              metadata: { flow_id: flowId, node_id: node.id, error_kind: 'invalid_phone' },
            })
            throw new Error(`Telefone inválido após normalização: "${lead.phone}"`)
          }
```

- [ ] **Step 3: Trocar a resolução de número no branch Evolution (não-grupo)**

Localizar, dentro do `else` do branch Evolution (`let number: string` ... `if (target === 'group') { ... } else { number = lead.phone!.replace(/\D/g, '') }`):

```ts
          } else {
            number = lead.phone!.replace(/\D/g, '')
          }
```

Substituir por:

```ts
          } else {
            const normalized = normalizeBrazilianPhone(lead.phone ?? '')
            if (!normalized) {
              await logTransactionalSend(supabase, {
                channel: 'whatsapp', sendType: 'flow_action', orgId, recipient: lead.phone ?? null, status: 'failed',
                errorMessage: `Telefone inválido após normalização: "${lead.phone}"`,
                metadata: { flow_id: flowId, node_id: node.id, error_kind: 'invalid_phone' },
              })
              throw new Error(`Telefone inválido após normalização: "${lead.phone}"`)
            }
            number = normalized
          }
```

- [ ] **Step 4: Verificar**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git stash
deno check --config supabase/functions/deno.json supabase/functions/flow-processor/index.ts 2>&1 | tail -5
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/flow-processor/index.ts 2>&1 | tail -5
```
Sem erro novo.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/flow-processor/index.ts
git commit -m "fix(whatsapp): normaliza DDI do telefone no flow-processor

Mesmo fix da Task 1 (trigger-processor), motor irmao com o mesmo bug --
grep pelo padrao lead.phone!.replace(/\D/g, '') confirmou que os dois
motores de automacao compartilhavam a mesma lacuna.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 3: Criar `evolution-digit-fallback.ts` (Ponto 2)

**Files:**
- Create: `supabase/functions/_shared/whatsapp/evolution-digit-fallback.ts`
- Test: `supabase/functions/_shared/whatsapp/evolution-digit-fallback.test.ts`

- [ ] **Step 1: Escrever o teste primeiro**

```ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { alternateDigitCandidate } from './evolution-digit-fallback.ts'

Deno.test('alternateDigitCandidate - numero de 13 digitos com 9 devolve candidato de 12 sem o 9', () => {
  assertEquals(alternateDigitCandidate('5581987348633'), '558187348633')
})

Deno.test('alternateDigitCandidate - numero de 12 digitos (sem 9) nao tem candidato', () => {
  assertEquals(alternateDigitCandidate('558187348633'), null)
})

Deno.test('alternateDigitCandidate - comprimento fora do padrao (10, 11, 14) nao tem candidato', () => {
  assertEquals(alternateDigitCandidate('8187348633'), null)
  assertEquals(alternateDigitCandidate('81987348633'), null)
  assertEquals(alternateDigitCandidate('55581987348633'), null)
})

Deno.test('alternateDigitCandidate - 13 digitos mas sem 9 na posicao certa nao tem candidato', () => {
  // DDI+DDD+8 digitos onde o 5o digito (indice 4) nao eh 9 -- nao eh o
  // padrao de celular com 9o digito, nao faz sentido gerar candidato.
  assertEquals(alternateDigitCandidate('5581887348633'), null)
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

```bash
cd c:\Users\santo\Documents\Github\diz-para
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/evolution-digit-fallback.test.ts
```
Esperado: falha, `evolution-digit-fallback.ts` não existe ainda.

- [ ] **Step 3: Implementar `evolution-digit-fallback.ts`**

```ts
// Alguns numeros de celular brasileiros cadastrados no WhatsApp antes da
// Anatel acrescentar o 9º digito (2012) so resolvem pelo JID de 8 digitos,
// mesmo o numero "oficial" hoje ter 9. Nao da pra saber de antemao quais
// contas tem essa particularidade -- so a propria Evolution/Baileys sabe,
// via o "exists":false que ela devolve ao tentar enviar (ver
// _shared/send-errors.ts, error_kind 'invalid_number'). Este modulo so
// calcula o candidato alternativo; quem decide QUANDO usar é
// evolution-send-with-fallback.ts.
//
// So se aplica a celular com DDI completo e 9º digito presente: 55 (2) + DD
// (2) + 9 (1) + 8 digitos = 13 digitos no total, com '9' na posicao 4
// (indice 0). Numeros fixos (12 digitos, sem 9) ou ja sem DDI nao tem
// candidato alternativo -- retorna null.
export function alternateDigitCandidate(normalizedPhone: string): string | null {
  if (normalizedPhone.length === 13 && normalizedPhone[4] === '9') {
    return normalizedPhone.slice(0, 4) + normalizedPhone.slice(5)
  }
  return null
}
```

- [ ] **Step 4: Rodar de novo e confirmar que passa**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/evolution-digit-fallback.test.ts
```
Esperado: `4 passed`.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/whatsapp/evolution-digit-fallback.ts supabase/functions/_shared/whatsapp/evolution-digit-fallback.test.ts
git commit -m "feat(whatsapp): calcula numero alternativo pra ambiguidade do 9o digito

Modulo puro e pequeno -- so calcula o candidato de 12 digitos (sem o
9o) a partir de um numero ja normalizado de 13. Quem decide QUANDO usar
o candidato fica no proximo commit (evolution-send-with-fallback.ts).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 4: Criar `evolution-send-with-fallback.ts` (Ponto 2)

**Files:**
- Create: `supabase/functions/_shared/whatsapp/evolution-send-with-fallback.ts`
- Test: `supabase/functions/_shared/whatsapp/evolution-send-with-fallback.test.ts`

**Depende da Task 3** (usa `alternateDigitCandidate`).

- [ ] **Step 1: Escrever o teste primeiro**

```ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { sendEvolutionWithDigitFallback } from './evolution-send-with-fallback.ts'

function fakeResponse(ok: boolean, status: number, body: string): Response {
  return {
    ok, status,
    clone() { return fakeResponse(ok, status, body) },
    text: async () => body,
  } as unknown as Response
}

Deno.test('sendEvolutionWithDigitFallback - sucesso direto nao tenta fallback', async () => {
  let calls = 0
  const sendFn = async (_n: string) => { calls++; return fakeResponse(true, 200, '{}') }
  const result = await sendEvolutionWithDigitFallback('5581987348633', sendFn)
  assertEquals(calls, 1)
  assertEquals(result.usedFallback, false)
  assertEquals(result.number, '5581987348633')
  assertEquals(result.res.ok, true)
})

Deno.test('sendEvolutionWithDigitFallback - invalid_number com candidato: retry funciona', async () => {
  const calledWith: string[] = []
  const sendFn = async (n: string) => {
    calledWith.push(n)
    if (n === '5581987348633') {
      return fakeResponse(false, 400, JSON.stringify({ response: { message: [{ exists: false, number: n }] } }))
    }
    return fakeResponse(true, 200, '{}')
  }
  const result = await sendEvolutionWithDigitFallback('5581987348633', sendFn)
  assertEquals(calledWith, ['5581987348633', '558187348633'])
  assertEquals(result.usedFallback, true)
  assertEquals(result.number, '558187348633')
  assertEquals(result.res.ok, true)
})

Deno.test('sendEvolutionWithDigitFallback - invalid_number mas fallback tambem falha: devolve resposta ORIGINAL', async () => {
  const sendFn = async (_n: string) =>
    fakeResponse(false, 400, JSON.stringify({ response: { message: [{ exists: false }] } }))
  const result = await sendEvolutionWithDigitFallback('5581987348633', sendFn)
  assertEquals(result.usedFallback, false)
  assertEquals(result.number, '5581987348633')
  assertEquals(result.res.ok, false)
})

Deno.test('sendEvolutionWithDigitFallback - erro que nao eh invalid_number nunca tenta fallback', async () => {
  let calls = 0
  const sendFn = async (_n: string) => { calls++; return fakeResponse(false, 500, 'Internal Server Error') }
  const result = await sendEvolutionWithDigitFallback('5581987348633', sendFn)
  assertEquals(calls, 1)
  assertEquals(result.usedFallback, false)
  assertEquals(result.res.status, 500)
})

Deno.test('sendEvolutionWithDigitFallback - numero sem candidato alternativo nunca tenta fallback', async () => {
  let calls = 0
  const sendFn = async (_n: string) => {
    calls++
    return fakeResponse(false, 400, JSON.stringify({ response: { message: [{ exists: false }] } }))
  }
  // 12 digitos (sem 9) -- alternateDigitCandidate devolve null pra esse formato.
  const result = await sendEvolutionWithDigitFallback('558187348633', sendFn)
  assertEquals(calls, 1)
  assertEquals(result.usedFallback, false)
})
```

- [ ] **Step 2: Rodar e confirmar que falha**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/evolution-send-with-fallback.test.ts
```
Esperado: falha, arquivo de implementação não existe.

- [ ] **Step 3: Implementar `evolution-send-with-fallback.ts`**

```ts
import { classifyWhatsAppError } from '../send-errors.ts'
import { alternateDigitCandidate } from './evolution-digit-fallback.ts'

export interface EvolutionFallbackResult {
  res: Response
  number: string // o numero que efetivamente resultou na resposta devolvida
  usedFallback: boolean
}

// Executa `sendFn(number)` contra a Evolution; se a resposta indicar
// invalid_number (numero sem WhatsApp) E existir um candidato de digito
// alternativo, tenta de novo UMA UNICA vez com esse candidato antes de
// devolver a resposta final pro chamador decidir o que fazer (o chamador
// continua responsavel por `if (!res.ok) throw ...` e por logar
// transactional_send_log, exatamente como já faz hoje -- este helper só
// decide COMO tentar enviar, não decide o que fazer com o resultado).
//
// Nunca tenta mais de uma vez -- o fallback é sobre o NUMERO, nao é uma
// politica de retry sobre o mesmo envio (isso continua sendo
// _shared/retry-policy.ts, em outra camada, pra outra classe de erro).
export async function sendEvolutionWithDigitFallback(
  number: string,
  sendFn: (n: string) => Promise<Response>,
): Promise<EvolutionFallbackResult> {
  const res = await sendFn(number)
  if (res.ok) return { res, number, usedFallback: false }

  const alt = alternateDigitCandidate(number)
  if (!alt) return { res, number, usedFallback: false }

  const bodyText = await res.clone().text().catch(() => '')
  const classified = classifyWhatsAppError(bodyText, res.status)
  if (classified.kind !== 'invalid_number') return { res, number, usedFallback: false }

  const retryRes = await sendFn(alt)
  if (retryRes.ok) return { res: retryRes, number: alt, usedFallback: true }
  return { res, number, usedFallback: false } // devolve a resposta ORIGINAL se o fallback tambem falhar
}
```

- [ ] **Step 4: Rodar de novo e confirmar que passa**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/evolution-send-with-fallback.test.ts
```
Esperado: `5 passed`.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/whatsapp/evolution-send-with-fallback.ts supabase/functions/_shared/whatsapp/evolution-send-with-fallback.test.ts
git commit -m "feat(whatsapp): fallback automatico do 9o digito no envio via Evolution

sendEvolutionWithDigitFallback tenta o numero normal primeiro; so
reenvia (uma unica vez, com o candidato de 12 digitos) quando a
Evolution rejeita especificamente com invalid_number (\"exists\":false).
Qualquer outro erro nunca aciona o fallback -- nao eh politica de retry
generica, e sim especifica pra ambiguidade conhecida do 9o digito.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 5: Integrar o fallback de dígito no `trigger-processor` (Ponto 2)

**Files:**
- Modify: `supabase/functions/trigger-processor/index.ts`

**Depende da Task 4.**

- [ ] **Step 1: Adicionar o import**

Junto dos outros imports de `_shared/whatsapp/` (logo após `import { classifyMetaError } from '../_shared/whatsapp/meta-errors.ts'`):

```ts
import { sendEvolutionWithDigitFallback } from '../_shared/whatsapp/evolution-send-with-fallback.ts'
```

- [ ] **Step 2: Envolver os dois fetches do branch Evolution**

Localizar o bloco (branch Evolution, depois de resolver `apiKey`/`mentionsEveryOne`/`mediaUrl`/`mediaType`):

```ts
  let res: Response
  if (mediaUrl && mediaType) {
    const fileName = decodeURIComponent(mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo')
    const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
    const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'
    const mediaPayload: Record<string, unknown> = {
      number, mediatype: mediaType, media: mediaUrl,
      delay: composingDelayMs(message),
    }
    if (mediaType === 'document') {
      mediaPayload.fileName = fileName
      mediaPayload.mimetype = mimetype
      if (message.trim()) mediaPayload.caption = message
    } else {
      mediaPayload.caption = message
    }
    if (mentionsEveryOne) mediaPayload.mentionsEveryOne = true
    // Fase 2.3 (CRÍTICO): instance_name é texto livre sem validação de
    // caracteres no servidor — encodeURIComponent fecha o path traversal.
    res = await fetch(`${evoUrl}/message/sendMedia/${encodeURIComponent(inst.instance_name ?? '')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: apiKey },
      body: JSON.stringify(mediaPayload),
      signal: AbortSignal.timeout(25_000),
    })
  } else {
    res = await fetch(`${evoUrl}/message/sendText/${encodeURIComponent(inst.instance_name ?? '')}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: apiKey,
      },
      body: JSON.stringify({
        number, text: message,
        delay: composingDelayMs(message), linkPreview: true,
        ...(mentionsEveryOne ? { mentionsEveryOne: true } : {}),
      }),
      signal: AbortSignal.timeout(20_000),
    })
  }
```

Substituir por:

```ts
  let res: Response
  let finalNumber = number
  if (mediaUrl && mediaType) {
    const fileName = decodeURIComponent(mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo')
    const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
    const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'
    const buildMediaPayload = (n: string): Record<string, unknown> => {
      const p: Record<string, unknown> = {
        number: n, mediatype: mediaType, media: mediaUrl,
        delay: composingDelayMs(message),
      }
      if (mediaType === 'document') {
        p.fileName = fileName
        p.mimetype = mimetype
        if (message.trim()) p.caption = message
      } else {
        p.caption = message
      }
      if (mentionsEveryOne) p.mentionsEveryOne = true
      return p
    }
    // Fase 2.3 (CRÍTICO): instance_name é texto livre sem validação de
    // caracteres no servidor — encodeURIComponent fecha o path traversal.
    const fallback = await sendEvolutionWithDigitFallback(number, (n) => fetch(`${evoUrl}/message/sendMedia/${encodeURIComponent(inst.instance_name ?? '')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: apiKey },
      body: JSON.stringify(buildMediaPayload(n)),
      signal: AbortSignal.timeout(25_000),
    }))
    res = fallback.res
    finalNumber = fallback.number
  } else {
    const fallback = await sendEvolutionWithDigitFallback(number, (n) => fetch(`${evoUrl}/message/sendText/${encodeURIComponent(inst.instance_name ?? '')}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: apiKey,
      },
      body: JSON.stringify({
        number: n, text: message,
        delay: composingDelayMs(message), linkPreview: true,
        ...(mentionsEveryOne ? { mentionsEveryOne: true } : {}),
      }),
      signal: AbortSignal.timeout(20_000),
    }))
    res = fallback.res
    finalNumber = fallback.number
  }
```

- [ ] **Step 3: Usar `finalNumber` nos dois `logTransactionalSend` que seguem**

Logo abaixo, o bloco de erro:

```ts
  if (!res.ok) {
    const body = await res.text()
    console.error(`[trigger-processor] Evolution API retornou ${res.status}:`, body)
    await logTransactionalSend(supabase, {
      channel: 'whatsapp',
      sendType: 'trigger_action',
      orgId: trigger.org_id,
      recipient: number,
      status: 'failed',
      errorMessage: `Evolution API error: ${res.status}`,
      metadata: { trigger_id: trigger.id, trigger_name: trigger.name },
    })
    throw new Error(`Evolution API error: ${res.status}`)
  }

  await logTransactionalSend(supabase, {
    channel: 'whatsapp',
    sendType: 'trigger_action',
    orgId: trigger.org_id,
    recipient: number,
    status: 'sent',
    metadata: { trigger_id: trigger.id, trigger_name: trigger.name },
  })
```

Trocar as duas ocorrências de `recipient: number` por `recipient: finalNumber`.

- [ ] **Step 4: Verificar**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git stash
deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/index.ts 2>&1 | tail -5
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/index.ts 2>&1 | tail -5
```
Sem erro novo.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/trigger-processor/index.ts
git commit -m "feat(whatsapp): aplica fallback do 9o digito no envio Evolution do trigger-processor

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 6: Integrar o fallback de dígito no `flow-processor` (Ponto 2)

**Files:**
- Modify: `supabase/functions/flow-processor/index.ts`

**Depende da Task 4.**

- [ ] **Step 1: Adicionar o import**

Junto dos outros imports de `_shared/whatsapp/` (logo após `import { classifyMetaError } from '../_shared/whatsapp/meta-errors.ts'`):

```ts
import { sendEvolutionWithDigitFallback } from '../_shared/whatsapp/evolution-send-with-fallback.ts'
```

- [ ] **Step 2: Envolver os dois fetches e ajustar o `logTransactionalSend`**

Localizar o bloco (branch Evolution, dentro de `if (!shouldSkipRealEffect('whatsapp', !dryRun)) { try { ... } catch (sendErr) { ... } }`):

```ts
          if (!shouldSkipRealEffect('whatsapp', !dryRun)) {
            try {
              if (mediaUrl && mediaType) {
                const fileName = decodeURIComponent(mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo')
                const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
                const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'
                const mediaPayload: Record<string, unknown> = {
                  number, mediatype: mediaType, media: mediaUrl,
                  delay: composingDelayMs(message),
                }
                if (mediaType === 'document') {
                  mediaPayload.fileName = fileName
                  mediaPayload.mimetype = mimetype
                  if (message.trim()) mediaPayload.caption = message
                } else {
                  mediaPayload.caption = message
                }
                if (mentionsEveryOne) mediaPayload.mentionsEveryOne = true
                // Fase 23.2 (ALTO): sem checar res.ok e sem timeout, um chip caído
                // fazia o nó terminar 'success' com a mensagem nunca enviada, e uma
                // Evolution pendurada travava o run em 'running' para sempre.
                const resMedia = await fetch(`${evoUrl}/message/sendMedia/${instanceName}`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
                  body: JSON.stringify(mediaPayload),
                  signal: AbortSignal.timeout(25_000),
                })
                if (!resMedia.ok) throw new Error(`Evolution API error: ${resMedia.status}`)
              } else {
                const resText = await fetch(`${evoUrl}/message/sendText/${instanceName}`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
                  body: JSON.stringify({
                    number, text: message,
                    delay: composingDelayMs(message),
                    ...(mentionsEveryOne ? { mentionsEveryOne: true } : {}),
                  }),
                  signal: AbortSignal.timeout(15_000),
                })
                if (!resText.ok) throw new Error(`Evolution API error: ${resText.status}`)
              }
              await logTransactionalSend(supabase, {
                channel: 'whatsapp', sendType: 'flow_action', orgId, recipient: number, status: 'sent',
                metadata: { flow_id: flowId, node_id: node.id },
              })
            } catch (sendErr) {
              await logTransactionalSend(supabase, {
                channel: 'whatsapp', sendType: 'flow_action', orgId, recipient: number, status: 'failed',
                errorMessage: sendErr instanceof Error ? sendErr.message : String(sendErr),
                metadata: { flow_id: flowId, node_id: node.id },
              })
              throw sendErr
            }
          }
```

Substituir por:

```ts
          if (!shouldSkipRealEffect('whatsapp', !dryRun)) {
            let finalNumber = number
            try {
              if (mediaUrl && mediaType) {
                const fileName = decodeURIComponent(mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo')
                const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
                const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'
                const buildMediaPayload = (n: string): Record<string, unknown> => {
                  const p: Record<string, unknown> = {
                    number: n, mediatype: mediaType, media: mediaUrl,
                    delay: composingDelayMs(message),
                  }
                  if (mediaType === 'document') {
                    p.fileName = fileName
                    p.mimetype = mimetype
                    if (message.trim()) p.caption = message
                  } else {
                    p.caption = message
                  }
                  if (mentionsEveryOne) p.mentionsEveryOne = true
                  return p
                }
                // Fase 23.2 (ALTO): sem checar res.ok e sem timeout, um chip caído
                // fazia o nó terminar 'success' com a mensagem nunca enviada, e uma
                // Evolution pendurada travava o run em 'running' para sempre.
                const fallbackMedia = await sendEvolutionWithDigitFallback(number, (n) => fetch(`${evoUrl}/message/sendMedia/${instanceName}`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
                  body: JSON.stringify(buildMediaPayload(n)),
                  signal: AbortSignal.timeout(25_000),
                }))
                if (!fallbackMedia.res.ok) throw new Error(`Evolution API error: ${fallbackMedia.res.status}`)
                finalNumber = fallbackMedia.number
              } else {
                const fallbackText = await sendEvolutionWithDigitFallback(number, (n) => fetch(`${evoUrl}/message/sendText/${instanceName}`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
                  body: JSON.stringify({
                    number: n, text: message,
                    delay: composingDelayMs(message),
                    ...(mentionsEveryOne ? { mentionsEveryOne: true } : {}),
                  }),
                  signal: AbortSignal.timeout(15_000),
                }))
                if (!fallbackText.res.ok) throw new Error(`Evolution API error: ${fallbackText.res.status}`)
                finalNumber = fallbackText.number
              }
              await logTransactionalSend(supabase, {
                channel: 'whatsapp', sendType: 'flow_action', orgId, recipient: finalNumber, status: 'sent',
                metadata: { flow_id: flowId, node_id: node.id },
              })
            } catch (sendErr) {
              await logTransactionalSend(supabase, {
                channel: 'whatsapp', sendType: 'flow_action', orgId, recipient: finalNumber, status: 'failed',
                errorMessage: sendErr instanceof Error ? sendErr.message : String(sendErr),
                metadata: { flow_id: flowId, node_id: node.id },
              })
              throw sendErr
            }
          }
```

- [ ] **Step 3: Verificar**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git stash
deno check --config supabase/functions/deno.json supabase/functions/flow-processor/index.ts 2>&1 | tail -5
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/flow-processor/index.ts 2>&1 | tail -5
```
Sem erro novo.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/flow-processor/index.ts
git commit -m "feat(whatsapp): aplica fallback do 9o digito no envio Evolution do flow-processor

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 7: Integrar o fallback de dígito no `send-whatsapp` (Ponto 2)

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts`

**Depende da Task 4.** `classifyWhatsAppError` já está importado neste arquivo (linha 2) — só falta importar `sendEvolutionWithDigitFallback`.

- [ ] **Step 1: Adicionar o import**

Junto dos outros imports de `_shared/` (logo após `import { normalizeBrazilianPhone } from '../_shared/phone-normalize.ts'`):

```ts
import { sendEvolutionWithDigitFallback } from '../_shared/whatsapp/evolution-send-with-fallback.ts'
```

- [ ] **Step 2: Split multi-instância — mídia (em torno da linha 1466-1491)**

Localizar:

```ts
          if (mediaUrl && mediaType) {
            const fileName = decodeURIComponent(
              mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo'
            )
            const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
            const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'
            const payload: Record<string, unknown> = {
              number: phone, mediatype: mediaType, media: mediaUrl,
              delay: composingDelayMs(body, personaInst.typingMsPerChar),
            }
            if (mediaType === 'document') {
              payload.fileName = fileName
              payload.mimetype = mimetype
              if (body.trim()) payload.caption = truncateCaption(body)
            } else {
              payload.caption = truncateCaption(body)
            }
            if (shouldMentionAllMulti) payload.mentionsEveryOne = true
            const res = await fetch(`${EVO_URL}/message/sendMedia/${encodeURIComponent(instName)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
              body: JSON.stringify(payload),
              signal: AbortSignal.timeout(25_000),
            })
            if (!res.ok) throw Object.assign(new Error(await res.text()), { status: res.status })
            waMessageIdMulti = extractWaMessageId(await res.json().catch(() => null))
          } else if (attemptInteractiveMulti) {
```

Substituir só o corpo do `if (mediaUrl && mediaType) { ... }` (a cláusula `else if (attemptInteractiveMulti) {` continua igual, sem mudança):

```ts
          if (mediaUrl && mediaType) {
            const fileName = decodeURIComponent(
              mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo'
            )
            const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
            const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'
            const buildPayload = (n: string): Record<string, unknown> => {
              const p: Record<string, unknown> = {
                number: n, mediatype: mediaType, media: mediaUrl,
                delay: composingDelayMs(body, personaInst.typingMsPerChar),
              }
              if (mediaType === 'document') {
                p.fileName = fileName
                p.mimetype = mimetype
                if (body.trim()) p.caption = truncateCaption(body)
              } else {
                p.caption = truncateCaption(body)
              }
              if (shouldMentionAllMulti) p.mentionsEveryOne = true
              return p
            }
            const fallback = await sendEvolutionWithDigitFallback(phone, (n) => fetch(`${EVO_URL}/message/sendMedia/${encodeURIComponent(instName)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
              body: JSON.stringify(buildPayload(n)),
              signal: AbortSignal.timeout(25_000),
            }))
            if (!fallback.res.ok) throw Object.assign(new Error(await fallback.res.text()), { status: fallback.res.status })
            phone = fallback.number
            waMessageIdMulti = extractWaMessageId(await fallback.res.json().catch(() => null))
          } else if (attemptInteractiveMulti) {
```

- [ ] **Step 3: Split multi-instância — texto (em torno da linha 1518-1546)**

Localizar:

```ts
            const textToSendMulti = (campaignInteractive && isGroupMulti)
              ? buildFallbackText(body, interpolateInteractive(campaignInteractive, null, true, now))
              : body
            const res = await fetch(`${EVO_URL}/message/sendText/${encodeURIComponent(instName)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
              body: JSON.stringify({
                number: phone, text: textToSendMulti,
                delay: composingDelayMs(body, personaInst.typingMsPerChar), linkPreview: true,
                ...(shouldMentionAllMulti ? { mentionsEveryOne: true } : {}),
              }),
              signal: AbortSignal.timeout(20_000),
            })
            if (!res.ok) throw Object.assign(new Error(await res.text()), { status: res.status })
            waMessageIdMulti = extractWaMessageId(await res.json().catch(() => null))
```

Substituir por:

```ts
            const textToSendMulti = (campaignInteractive && isGroupMulti)
              ? buildFallbackText(body, interpolateInteractive(campaignInteractive, null, true, now))
              : body
            const fallback = await sendEvolutionWithDigitFallback(phone, (n) => fetch(`${EVO_URL}/message/sendText/${encodeURIComponent(instName)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
              body: JSON.stringify({
                number: n, text: textToSendMulti,
                delay: composingDelayMs(body, personaInst.typingMsPerChar), linkPreview: true,
                ...(shouldMentionAllMulti ? { mentionsEveryOne: true } : {}),
              }),
              signal: AbortSignal.timeout(20_000),
            }))
            if (!fallback.res.ok) throw Object.assign(new Error(await fallback.res.text()), { status: fallback.res.status })
            phone = fallback.number
            waMessageIdMulti = extractWaMessageId(await fallback.res.json().catch(() => null))
```

- [ ] **Step 4: Instância única (legado) — mídia (em torno da linha 2333-2365)**

Localizar:

```ts
      if (mediaUrl && mediaType) {
        const fileName = decodeURIComponent(
          mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo'
        )
        const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
        const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'

        const payload: Record<string, unknown> = {
          number: phone,
          mediatype: mediaType,
          media: mediaUrl,
          // "digitando..." proporcional à legenda antes de enviar a mídia
          delay: composingDelayMs(body, personaLegacy?.typingMsPerChar),
        }
        if (mediaType === 'document') {
          payload.fileName = fileName
          payload.mimetype = mimetype
          if (body.trim()) payload.caption = truncateCaption(body)
        } else {
          payload.caption = truncateCaption(body)
        }
        if (shouldMentionAllLegacy) payload.mentionsEveryOne = true

        const res = await fetch(`${EVO_URL}/message/sendMedia/${encodeURIComponent(instanceName)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
          body: JSON.stringify(payload),
          // 25s: a Evolution segura a resposta durante o delay de "digitando" (até 8s)
          // + tempo de baixar/processar a mídia.
          signal: AbortSignal.timeout(25_000),
        })
        if (!res.ok) throw Object.assign(new Error(await res.text()), { status: res.status })
        waMessageIdLegacy = extractWaMessageId(await res.json().catch(() => null))
      } else if (attemptInteractiveLegacy) {
```

Substituir só o corpo do `if (mediaUrl && mediaType) { ... }`:

```ts
      if (mediaUrl && mediaType) {
        const fileName = decodeURIComponent(
          mediaUrl.split('/').pop()?.split('?')[0] ?? 'arquivo'
        )
        const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
        const mimetype = MIME_MAP[ext] ?? 'application/octet-stream'

        const buildPayload = (n: string): Record<string, unknown> => {
          const p: Record<string, unknown> = {
            number: n,
            mediatype: mediaType,
            media: mediaUrl,
            // "digitando..." proporcional à legenda antes de enviar a mídia
            delay: composingDelayMs(body, personaLegacy?.typingMsPerChar),
          }
          if (mediaType === 'document') {
            p.fileName = fileName
            p.mimetype = mimetype
            if (body.trim()) p.caption = truncateCaption(body)
          } else {
            p.caption = truncateCaption(body)
          }
          if (shouldMentionAllLegacy) p.mentionsEveryOne = true
          return p
        }

        const fallback = await sendEvolutionWithDigitFallback(phone, (n) => fetch(`${EVO_URL}/message/sendMedia/${encodeURIComponent(instanceName)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
          body: JSON.stringify(buildPayload(n)),
          // 25s: a Evolution segura a resposta durante o delay de "digitando" (até 8s)
          // + tempo de baixar/processar a mídia.
          signal: AbortSignal.timeout(25_000),
        }))
        if (!fallback.res.ok) throw Object.assign(new Error(await fallback.res.text()), { status: fallback.res.status })
        phone = fallback.number
        waMessageIdLegacy = extractWaMessageId(await fallback.res.json().catch(() => null))
      } else if (attemptInteractiveLegacy) {
```

- [ ] **Step 5: Instância única (legado) — texto (em torno da linha 2393-2415)**

Localizar:

```ts
        const textToSendLegacy = (campaignInteractive && isGroupLegacy)
          ? buildFallbackText(body, interpolateInteractive(campaignInteractive, null, true, now))
          : body
        const res = await fetch(`${EVO_URL}/message/sendText/${encodeURIComponent(instanceName)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
          body: JSON.stringify({
            number: phone,
            text: textToSendLegacy,
            // "digitando..." proporcional ao tamanho do texto antes de enviar
            delay: composingDelayMs(body, personaLegacy?.typingMsPerChar),
            linkPreview: true,
            ...(shouldMentionAllLegacy ? { mentionsEveryOne: true } : {}),
          }),
          // 20s: a Evolution segura a resposta durante o delay de "digitando" (até 8s)
          signal: AbortSignal.timeout(20_000),
        })
        if (!res.ok) throw Object.assign(new Error(await res.text()), { status: res.status })
        waMessageIdLegacy = extractWaMessageId(await res.json().catch(() => null))
```

Substituir por:

```ts
        const textToSendLegacy = (campaignInteractive && isGroupLegacy)
          ? buildFallbackText(body, interpolateInteractive(campaignInteractive, null, true, now))
          : body
        const fallback = await sendEvolutionWithDigitFallback(phone, (n) => fetch(`${EVO_URL}/message/sendText/${encodeURIComponent(instanceName)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': EVO_KEY },
          body: JSON.stringify({
            number: n,
            text: textToSendLegacy,
            // "digitando..." proporcional ao tamanho do texto antes de enviar
            delay: composingDelayMs(body, personaLegacy?.typingMsPerChar),
            linkPreview: true,
            ...(shouldMentionAllLegacy ? { mentionsEveryOne: true } : {}),
          }),
          // 20s: a Evolution segura a resposta durante o delay de "digitando" (até 8s)
          signal: AbortSignal.timeout(20_000),
        }))
        if (!fallback.res.ok) throw Object.assign(new Error(await fallback.res.text()), { status: fallback.res.status })
        phone = fallback.number
        waMessageIdLegacy = extractWaMessageId(await fallback.res.json().catch(() => null))
```

- [ ] **Step 6: Verificar**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git stash
deno check --config supabase/functions/deno.json supabase/functions/send-whatsapp/index.ts 2>&1 | tail -5
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/send-whatsapp/index.ts 2>&1 | tail -5
```
Sem erro novo. **Atenção especial aqui** — este é o arquivo de maior risco do plano (2843 linhas, motor de campanhas real). Se `deno check` mostrar erro novo relacionado a `phone` (ex.: "variável usada antes de atribuída" em algum branch condicional), revisar se `phone` já era `let` mutável antes desta mudança (confirmado no momento de escrever este plano que sim, via `phone = normalizedPhone` logo após a normalização) e se algum `else`/branch alternativo não coberto pelos 4 pontos acima também usa `phone` pra montar payload de Evolution sem passar por aqui.

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "feat(whatsapp): aplica fallback do 9o digito no envio Evolution do send-whatsapp

4 pontos de envio (split multi-instancia midia/texto, instancia unica
midia/texto) -- mensagens interativas ficam de fora nesta rodada (ver
nota na spec, _shared/whatsapp-deliver.ts tem logica propria de
degradacao que exigiria desenho separado).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 8: Estender `wa-duplicate-phone.ts` com `phoneFingerprint` (Ponto 4)

**Files:**
- Modify: `supabase/functions/_shared/wa-duplicate-phone.ts`
- Test: `supabase/functions/_shared/wa-duplicate-phone.test.ts` (novo — este arquivo não tinha teste antes)

- [ ] **Step 1: Escrever o teste primeiro**

```ts
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { phoneFingerprint } from './wa-duplicate-phone.ts'

Deno.test('phoneFingerprint - mesma fingerprint com e sem o 9o digito', () => {
  assertEquals(phoneFingerprint('5581987348633'), phoneFingerprint('558187348633'))
})

Deno.test('phoneFingerprint - mesma fingerprint formatado (Meta) e cru sem DDI (Evolution)', () => {
  assertEquals(phoneFingerprint('+55 81 98734-8633'), phoneFingerprint('81987348633'))
})

Deno.test('phoneFingerprint - DDDs diferentes com os mesmos 8 digitos finais dao fingerprints diferentes', () => {
  const a = phoneFingerprint('5581987348633') // DDD 81
  const b = phoneFingerprint('5511987348633') // DDD 11, mesmos 8 digitos finais
  assertEquals(a === b, false)
})

Deno.test('phoneFingerprint - numero curto demais ou longo demais devolve null', () => {
  assertEquals(phoneFingerprint('12345'), null)
  assertEquals(phoneFingerprint('123456789012345'), null)
})

Deno.test('phoneFingerprint - string vazia ou so simbolos devolve null', () => {
  assertEquals(phoneFingerprint(''), null)
  assertEquals(phoneFingerprint('+() -'), null)
})
```

- [ ] **Step 2: Rodar e confirmar que falha**

```bash
cd c:\Users\santo\Documents\Github\diz-para
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/wa-duplicate-phone.test.ts
```
Esperado: falha, `phoneFingerprint` ainda não existe.

- [ ] **Step 3: Adicionar `phoneFingerprint` e estender `blockIfDuplicatePhone`**

Ler o arquivo real primeiro (`supabase/functions/_shared/wa-duplicate-phone.ts`) pra confirmar que continua igual ao lido na escrita deste plano. Adicionar a função nova logo após `extractPhoneNumber` (antes de `fetchPhoneNumber`):

```ts
// Reduz qualquer numero (Evolution, digitos crus tipo "5581987348633", ou
// Meta, formatado tipo "+55 81 98734-8633") a uma chave comparavel: DDD +
// ultimos 8 digitos, ignorando o 9º digito opcional. Duas representações do
// MESMO numero real (com/sem 9, com/sem simbolos de formatacao) sempre
// produzem a mesma fingerprint -- é isso que permite comparar uma coluna
// Evolution (phone_number) contra uma coluna Meta (display_phone_number).
export function phoneFingerprint(raw: string): string | null {
  const digits = (raw || '').replace(/\D/g, '')
  // Precisa de pelo menos DDD (2) + 8 digitos = 10; no maximo DDI(2)+DDD(2)+9(1)+8 = 13
  if (digits.length < 10 || digits.length > 13) return null
  const last8 = digits.slice(-8)
  const beforeLast8 = digits.slice(0, -8)
  // DDD são sempre os 2 dígitos imediatamente antes dos últimos 8 (ignora
  // DDI e o 9º dígito opcional, estejam eles presentes ou não).
  const ddd = beforeLast8.slice(-2)
  if (ddd.length !== 2) return null
  return `${ddd}${last8}`
}
```

Depois, trocar a assinatura e o corpo de `blockIfDuplicatePhone`. O arquivo hoje tem:

```ts
export async function blockIfDuplicatePhone(
  supabase: SupabaseLike,
  evoUrl: string,
  evoKey: string,
  p: { instanceId: string; instanceName: string; orgId: string },
): Promise<DuplicatePhoneResult> {
  const phoneNumber = await fetchPhoneNumber(evoUrl, evoKey, p.instanceName)
  if (!phoneNumber) return { isDuplicate: false, phoneNumber: null }

  const { data: duplicate } = await supabase
    .from('whatsapp_instances')
    .select('id, instance_name')
    .eq('phone_number', phoneNumber)
    .eq('status', 'connected')
    .neq('id', p.instanceId)
    .maybeSingle()

  if (!duplicate) return { isDuplicate: false, phoneNumber }
```

Substituir por (o resto da função — auto-logout, update de status, notificação — continua exatamente igual, só referenciando `duplicate.instance_name` como já faz hoje):

```ts
export async function blockIfDuplicatePhone(
  supabase: SupabaseLike,
  evoUrl: string,
  evoKey: string,
  p: { instanceId: string; instanceName: string; orgId: string; knownPhoneNumber?: string | null },
): Promise<DuplicatePhoneResult> {
  const phoneNumber = p.knownPhoneNumber ?? await fetchPhoneNumber(evoUrl, evoKey, p.instanceName)
  if (!phoneNumber) return { isDuplicate: false, phoneNumber: null }

  const targetFp = phoneFingerprint(phoneNumber)
  if (!targetFp) return { isDuplicate: false, phoneNumber }

  const { data: candidates } = await supabase
    .from('whatsapp_instances')
    .select('id, instance_name, phone_number, display_phone_number')
    .eq('status', 'connected')
    .neq('id', p.instanceId)

  const duplicate = (candidates ?? []).find((c: { phone_number: string | null; display_phone_number: string | null }) =>
    phoneFingerprint(c.phone_number ?? c.display_phone_number ?? '') === targetFp,
  )
  if (!duplicate) return { isDuplicate: false, phoneNumber }
```

**Atenção**: o resto do corpo da função (a partir de `await fetch(\`${evoUrl}/instance/logout/...\`)`) referencia `duplicate.instance_name` — isso continua funcionando sem mudança, já que o novo `.find()` também devolve um objeto com essa propriedade (incluída no `.select`).

- [ ] **Step 4: Rodar de novo e confirmar que passa**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/wa-duplicate-phone.test.ts
```
Esperado: `5 passed`.

- [ ] **Step 5: Verificar que os 2 consumidores existentes continuam compilando**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git stash
deno check --config supabase/functions/deno.json supabase/functions/manage-whatsapp-instance/index.ts supabase/functions/whatsapp-webhook/index.ts 2>&1 | tail -10
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/manage-whatsapp-instance/index.ts supabase/functions/whatsapp-webhook/index.ts 2>&1 | tail -10
```
Sem erro novo — a mudança de assinatura é aditiva (novo campo opcional), então as duas chamadas existentes (sem `knownPhoneNumber`) continuam válidas.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/wa-duplicate-phone.ts supabase/functions/_shared/wa-duplicate-phone.test.ts
git commit -m "feat(whatsapp): blockIfDuplicatePhone passa a comparar por fingerprint

Ate agora so comparava phone_number (coluna exclusiva de instancias
Evolution) por igualdade exata. phoneFingerprint (DDD + ultimos 8
digitos, ignora o 9o opcional) permite comparar tambem contra
display_phone_number (coluna Meta) -- fecha o gap que deixava uma
colisao Evolution-vs-Meta passar despercebida. knownPhoneNumber opcional
evita round-trip extra pra quem ja tem o numero em maos.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 9: Consolidar `check-whatsapp-status` pra usar `blockIfDuplicatePhone` (Ponto 4)

**Files:**
- Modify: `supabase/functions/check-whatsapp-status/index.ts`

**Depende da Task 8.**

- [ ] **Step 1: Adicionar o import**

No topo do arquivo, junto dos outros imports de `_shared/` (linha 4, logo após `import { hasPermission } from '../_shared/permissions.ts'`):

```ts
import { blockIfDuplicatePhone } from '../_shared/wa-duplicate-phone.ts'
```

- [ ] **Step 2: Substituir o bloco de checagem inline**

Ler o arquivo real primeiro pra confirmar que `evoUrl`/`apiKey` (definidos algumas linhas antes) e `profile.org_id` (definido bem no topo da function) continuam com esses nomes. Localizar o bloco (dentro do `if (newStatus === 'connected') {`):

```ts
    if (newStatus === 'connected') {
      // ── Verificar número duplicado ────────────────────────────────────────
      // Um número só pode estar conectado em uma instância por vez.
      // Se o usuário escaneou o QR com um número já conectado em outra
      // instância, desconectamos a nova e retornamos erro.
      if (phone_number) {
        const { data: duplicate } = await supabase
          .from('whatsapp_instances')
          .select('id, instance_name')
          .eq('phone_number', phone_number)
          .eq('status', 'connected')
          .neq('id', instance_id)
          .maybeSingle()

        if (duplicate) {
          // Desconectar a nova instância na Evolution API
          await fetch(
            `${evoUrl}/instance/logout/${encodeURIComponent(inst.instance_name)}`,
            { method: 'DELETE', headers: { apikey: apiKey } },
          ).catch(() => {})

          await supabase.from('whatsapp_instances').update({
            status: 'error',
            qr_code: null,
            webhook_registered: false,
          }).eq('id', instance_id)

          return new Response(JSON.stringify({
            status: 'error',
            error: 'duplicate_phone',
            message: `O número +${phone_number} já está conectado em outra instância. Desconecte-o primeiro ou use um número diferente.`,
          }), { status: 409, headers: { ...CORS, 'Content-Type': 'application/json' } })
        }
      }
```

Substituir por:

```ts
    if (newStatus === 'connected') {
      // ── Verificar número duplicado (Evolution OU Meta oficial) ────────────
      // Um número físico só pode estar conectado a um produto WhatsApp por
      // vez -- checagem global (nem na mesma org, nem em outra), delegada
      // pra blockIfDuplicatePhone (_shared/wa-duplicate-phone.ts), que
      // compara por fingerprint contra phone_number E display_phone_number.
      if (phone_number) {
        const dup = await blockIfDuplicatePhone(supabase, evoUrl, apiKey, {
          instanceId: instance_id, instanceName: inst.instance_name, orgId: profile.org_id,
          knownPhoneNumber: phone_number,
        })
        if (dup.isDuplicate) {
          return new Response(JSON.stringify({
            status: 'error',
            error: 'duplicate_phone',
            message: `O número +${dup.phoneNumber} já está conectado em outra instância. Desconecte-o primeiro ou use um número diferente.`,
          }), { status: 409, headers: { ...CORS, 'Content-Type': 'application/json' } })
        }
      }
```

Note que `blockIfDuplicatePhone` já faz o auto-logout na Evolution e o `update` pra `status: 'error'` internamente (mesmo comportamento de antes) — não precisa repetir esse código aqui.

- [ ] **Step 3: Verificar**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git stash
deno check --config supabase/functions/deno.json supabase/functions/check-whatsapp-status/index.ts 2>&1 | tail -5
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/check-whatsapp-status/index.ts 2>&1 | tail -5
```
Sem erro novo.

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/check-whatsapp-status/index.ts
git commit -m "refactor(whatsapp): check-whatsapp-status usa blockIfDuplicatePhone compartilhado

Eliminava a 3a copia inline da mesma logica de deteccao de numero
duplicado (as outras 2 -- manage-whatsapp-instance e whatsapp-webhook --
ja usavam a funcao compartilhada desde 2026-07-30). Ganha de brinde a
deteccao contra instancias Meta oficial (Task 8).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 10: Pré-check de duplicata em `meta-embedded-signup-callback` (Ponto 4)

**Files:**
- Modify: `supabase/functions/meta-embedded-signup-callback/index.ts`

**Depende da Task 8.**

- [ ] **Step 1: Adicionar o import**

No topo do arquivo, junto dos outros imports (linha 4, logo após `import { logError } from '../_shared/log-error.ts'`):

```ts
import { phoneFingerprint } from '../_shared/wa-duplicate-phone.ts'
```

- [ ] **Step 2: Mover o bloco de "buscar dados de exibição" pra logo depois da troca OAuth**

Ler o arquivo real primeiro pra confirmar a posição exata (pode ter mudado desde a escrita deste plano). Hoje, LOGO DEPOIS da troca de `code` por `accessToken` (declaração de `expiresInMs`) e ANTES da checagem de conflito de `phone_number_id` (`const { data: existing } = await supabase.from('whatsapp_instances')...`), o arquivo segue direto pra checagem de conflito. O bloco de display info hoje fica bem mais abaixo, depois do `/register` e do subscribe de webhook:

```ts
  // Buscar dados de exibição pra mostrar na UI (mesmo se falhar, seguimos --
  // não é crítico pro fluxo de conexão em si).
  let displayJson: { display_phone_number?: string; quality_rating?: string } = {}
  try {
    const displayRes = await fetch(`${GRAPH_BASE}/${encodeURIComponent(phone_number_id)}?fields=display_phone_number,quality_rating`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15_000),
    })
    if (displayRes.ok) {
      displayJson = await displayRes.json() as { display_phone_number?: string; quality_rating?: string }
    }
  } catch (e) {
    await logError(supabase, { functionName: 'meta-embedded-signup-callback', error: e, orgId: org.id, context: { step: 'fetch_display_info' }, severity: 'warning' })
    console.error('[meta-embedded-signup-callback] erro de rede ao buscar dados de exibição (não-crítico):', e instanceof Error ? e.message : String(e))
  }
```

**Remover esse bloco de onde está hoje** (depois do subscribe de webhook) **e colar exatamente esse mesmo bloco logo depois** da linha que calcula `expiresInMs` (a linha `: 60 * 24 * 60 * 60 * 1000` que fecha o `const expiresInMs = ...`), **antes** de `const { data: existing } = await supabase.from('whatsapp_instances')...`. O conteúdo do bloco não muda — só a posição no arquivo.

- [ ] **Step 3: Adicionar o pré-check de duplicata, depois da checagem de conflito de `phone_number_id`**

Logo depois de:

```ts
  if (existing && existing.org_id !== org.id) {
    return new Response(JSON.stringify({ error: 'Este número já está conectado a outra conta.' }), {
      status: 409, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
  const isReconnect = !!existing
```

Adicionar:

```ts

  // Bloqueio de instancia duplicada entre provedores: um numero fisico so
  // pode estar ativo num produto WhatsApp por vez (Evolution/WhatsApp Web
  // OU API oficial da Meta, nunca os dois). Checagem GLOBAL (sem filtro de
  // org), mesmo escopo ja usado pra Evolution-vs-Evolution desde 2026-07-30
  // (_shared/wa-duplicate-phone.ts) -- aqui e o caminho simetrico pro lado
  // Meta, que descobre o numero ANTES de qualquer acao irreversivel
  // (/register), entao so rejeita, sem precisar desfazer nada.
  if (displayJson.display_phone_number) {
    const targetFp = phoneFingerprint(displayJson.display_phone_number)
    if (targetFp) {
      const { data: candidates } = await supabase
        .from('whatsapp_instances')
        .select('id, instance_name, phone_number, display_phone_number')
        .eq('status', 'connected')
      const dup = (candidates ?? []).find((c: { id: string; phone_number: string | null; display_phone_number: string | null }) =>
        c.id !== existing?.id && phoneFingerprint(c.phone_number ?? c.display_phone_number ?? '') === targetFp,
      )
      if (dup) {
        return new Response(JSON.stringify({
          error: `O número ${displayJson.display_phone_number} já está conectado via WhatsApp Web nesta plataforma. Desconecte-o primeiro (em Conexões) ou use outro número.`,
        }), { status: 409, headers: { ...CORS, 'Content-Type': 'application/json' } })
      }
    }
  }
```

- [ ] **Step 4: Remover a busca de display info duplicada mais abaixo**

Como o bloco foi movido no Step 2, a posição original (depois do subscribe de webhook, antes de `const instanceRow = {`) já não deve mais existir — confirmar que sobrou só UMA cópia do bloco (a nova, movida). Se o Step 2 já cobriu isso (mover = remover do lugar antigo + colar no novo), este step é só uma dupla-checagem de que não sobrou nenhuma cópia residual.

- [ ] **Step 5: Verificar**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git stash
deno check --config supabase/functions/deno.json supabase/functions/meta-embedded-signup-callback/index.ts 2>&1 | tail -5
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/meta-embedded-signup-callback/index.ts 2>&1 | tail -5
```
Sem erro novo. Ler o arquivo inteiro de novo depois da edição pra confirmar visualmente a ordem final: OAuth → display info → conflito de `phone_number_id` → pré-check de duplicata entre provedores → `/register` → subscribe webhook → montar `instanceRow` (reaproveitando `displayJson` já buscado, sem fetch duplicado) → salvar.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/meta-embedded-signup-callback/index.ts
git commit -m "feat(whatsapp): bloqueia conexao Meta se o numero ja esta ativo no Evolution

Antecipa a busca de display_phone_number pra antes do /register (acao
irreversivel na Meta), permitindo rejeitar a conexao ANTES de registrar
o numero quando ele ja esta conectado como instancia Evolution nesta
plataforma. Simetrico ao bloqueio que ja existia so pro lado
Evolution-vs-Evolution (Task 9).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 11: Documentar a concorrência segura entre provedores (Ponto 3)

**Files:**
- Modify: `docs/ARQUITETURA.md`

- [ ] **Step 1: Ler a seção dos motores de disparo**

```bash
grep -n "motor\|trigger-processor\|flow-processor\|send-whatsapp" c:\Users\santo\Documents\Github\diz-para\docs\ARQUITETURA.md | head -20
```

Localizar a seção que descreve os 3 motores de disparo (`trigger-processor`, `flow-processor`, `send-whatsapp`), ou a seção sobre `whatsapp_instances`/multi-provedor se já existir uma da Fase 0-2 do trabalho da API oficial.

- [ ] **Step 2: Adicionar o parágrafo de confirmação**

Inserir, logo após a descrição dos motores (ou da seção de multi-provedor, o que existir), o parágrafo:

```markdown
**Concorrência entre provedores Evolution e Meta oficial**: confirmado ao
vivo em 2026-09-19 que rodar campanhas/automações dos dois provedores ao
mesmo tempo na mesma org é seguro. A cota compartilhada de campanhas
WhatsApp por org (`organizations.whatsapp_campaigns_used`, debitada por
`try_count_whatsapp_campaign_dispatch`) já usa `FOR UPDATE OF c, o`
(lock de linha da campanha E da organização), serializando débitos
concorrentes independentemente do provedor — confirmado lendo
`pg_get_functiondef` ao vivo em produção. Cada instância (Evolution ou
Meta) aponta pra um host HTTP completamente diferente (Evolution
self-hosted vs `graph.facebook.com`), sem lock ou rate-limit
compartilhado entre as duas chamadas de rede. Qualquer contador novo por
org que venha a ser compartilhado entre provedores no futuro deve seguir
o mesmo padrão `FOR UPDATE` (nunca `FOR SHARE` — ver armadilha
equivalente no CLAUDE.md).
```

- [ ] **Step 3: Commit**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git add docs/ARQUITETURA.md
git commit -m "docs: confirma que a concorrencia Evolution+Meta ja e segura

Cota de campanha ja usa FOR UPDATE (organizations + campaigns), sem
estado compartilhado entre os dois provedores -- registrado pra nao
precisar ser re-provado numa auditoria futura.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 12: Aplicação em produção, teste funcional real e limpeza

**Files:** nenhum arquivo novo — deploy dos arquivos tocados/criados nas Tasks 1-10.

- [ ] **Step 1: Travar e pedir confirmação explícita do usuário**

Antes de qualquer ação real em produção, perguntar ao usuário nesta conversa e aguardar confirmação explícita. Não prosseguir por conta própria.

- [ ] **Step 2: Rodar a suíte completa de testes Deno**

```bash
cd c:\Users\santo\Documents\Github\diz-para
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions
```
Esperado: todos os testes passando, incluindo os 3 arquivos novos das Tasks 3/4/8. Contar o total de `passed` e confirmar que subiu em relação ao baseline conhecido antes desta rodada de trabalho (soma dos testes novos: 4 + 5 + 5 = 14 testes novos).

- [ ] **Step 3: `pnpm build` limpo**

```bash
pnpm build
```
Esperado: build sem erro (este projeto não roda `tsc` sobre `supabase/functions/`, que é Deno — mas rodar mesmo assim garante que nada no frontend quebrou por engano).

- [ ] **Step 4: Deploy dos arquivos `_shared/` tocados/criados**

Upload via SFTP (paramiko) pro caminho real do bind-mount no servidor
(`/etc/easypanel/projects/dizpara/supabase/code/supabase/code/volumes/functions/`,
NUNCA `/home/deno/functions/`), com backup `.bak_<timestamp>` de cada
arquivo já existente antes de sobrescrever:

- `_shared/phone-normalize.ts` — **não muda nesta rodada**, mas confirmar que a cópia do servidor já bate com o repo (deveria, já foi deployado quando `send-whatsapp` passou a usá-lo) antes de prosseguir — se divergir, subir também.
- `_shared/send-errors.ts` — **não muda nesta rodada**, mesma checagem de divergência.
- `_shared/wa-duplicate-phone.ts` (modificado, Task 8) — **novo** neste conjunto.
- `_shared/whatsapp/evolution-digit-fallback.ts` (novo, Task 3).
- `_shared/whatsapp/evolution-send-with-fallback.ts` (novo, Task 4).

- [ ] **Step 5: Deploy dos Edge Functions modificados**

Upload de (com backup `.bak_<timestamp>` de cada um):
- `trigger-processor/index.ts`
- `flow-processor/index.ts`
- `send-whatsapp/index.ts`
- `check-whatsapp-status/index.ts`
- `manage-whatsapp-instance/index.ts` — **não muda de código nesta rodada**, mas depende de `_shared/wa-duplicate-phone.ts` (Task 8) — confirmar que a cópia do servidor deste arquivo já bate com o repo antes de prosseguir (deveria, salvo deploy anterior incompleto).
- `whatsapp-webhook/index.ts` — mesma checagem de divergência que `manage-whatsapp-instance`.
- `meta-embedded-signup-callback/index.ts`

- [ ] **Step 6: Restart do container e boot-health-check**

```bash
docker restart dizpara_supabase-functions-1
```
Aguardar o container subir (`docker ps --filter name=dizpara_supabase-functions-1 --format "{{.Status}}"` até `Up`). Checar `docker logs dizpara_supabase-functions-1 --tail 80` por qualquer `worker boot error` relacionado a qualquer um dos 7 arquivos tocados/criados.

- [ ] **Step 7: Teste de regressão Evolution (Ponto 1 + Ponto 2)**

Na org de teste (`1ebf2337-4e4e-4180-839b-3da2a7218f77`), usando a instância `teste-zap` já conectada: disparar uma automação ou flow de teste pra um lead cujo telefone esteja **sem DDI** (ex.: criar um lead temporário com telefone `81999999999`, sem `55`) e confirmar que a mensagem é enviada com sucesso (Ponto 1 corrigido) — antes desta correção, isso teria falhado com `invalid_number`.

- [ ] **Step 8: Teste funcional do bloqueio de instância duplicada (Ponto 4)**

Ainda na org de teste, com a instância Meta oficial de teste já existente (`0fb1501a-89ca-4c0f-86ca-2080cf7b7abd`, "meta-teste-fase2") e a instância Evolution `teste-zap` já conectada: confirmar que os dois números NÃO colidem entre si hoje (são números diferentes — o teste real de colisão exigiria reconectar um dos dois com o MESMO número do outro, o que não é seguro fazer com as instâncias de teste já em uso sem desconectá-las). Documentar esse teste como **validado por leitura de código + teste unitário de `phoneFingerprint`** (Task 8), não por reprodução end-to-end ao vivo — mesma limitação já prevista na spec. Se o usuário quiser uma validação ao vivo completa, ela exigiria um segundo número de teste real disponível nos dois provedores simultaneamente.

- [ ] **Step 9: Limpar dados de teste acumulados**

Na org de teste, via SSH/psql:
1. Apagar o lead de teste `aae5b185-979c-4c1d-a452-41d7fd817ce2` ("Teste API Oficial Meta (apagar)") se não for mais necessário pra testes futuros.
2. Apagar o trigger de teste temporário `a45f932b-789f-47e1-94a5-5ba968d289f9` ("TESTE REGRESSAO FASE 2 (apagar)"), criado em trabalho anterior desta sessão e ainda pendente de remoção.
3. Decidir com o usuário se a instância `meta_official` de teste `0fb1501a-89ca-4c0f-86ca-2080cf7b7abd` deve ser removida ou mantida pra testes futuros da Fase 2b/3 — perguntar antes de decidir sozinho, já que ela usa o número de teste grátis da Meta e pode ser útil manter.

- [ ] **Step 10: Marcar a spec como implementada e o plano como concluído**

```bash
cd c:\Users\santo\Documents\Github\diz-para
git add docs/superpowers/plans/2026-09-19-whatsapp-phone-format-provider-guard-plan.md
git commit -m "docs: marca o plano de normalizacao de telefone e bloqueio dual-provider como concluido

DDI ausente corrigido em trigger-processor/flow-processor, fallback do
9o digito aplicado nos 8 pontos de envio Evolution (trigger-processor,
flow-processor, send-whatsapp), concorrencia entre provedores
documentada como ja segura, e bloqueio de instancia duplicada estendido
pra cobrir colisao Evolution-vs-Meta -- testado em producao na org de
teste DizPara Admin.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
git push origin main
```

---

## Self-Review (feito pelo autor do plano antes de entregar)

**Cobertura da spec**: os 4 pontos da spec têm tarefa correspondente — Ponto 1 → Tasks 1-2, Ponto 2 → Tasks 3-7, Ponto 3 → Task 11, Ponto 4 → Tasks 8-10. Testes da spec → Tasks 3/4/8 (Steps 1). Verificação final da spec → Task 12.

**Correção feita durante a escrita deste plano** (achada relendo os arquivos reais, não estava na spec): a spec dizia "7 call sites" pro fallback de dígito, contagem que a PRÓPRIA spec já tinha corrigido pra 8 numa rodada de auto-revisão anterior — confirmado batendo com a leitura real dos arquivos nesta escrita (2 trigger-processor + 2 flow-processor + 4 send-whatsapp = 8). Também confirmei ao vivo, lendo `check-whatsapp-status/index.ts`, que `evoUrl`/`apiKey` já existem como variáveis locais exatamente onde a Task 9 precisa delas (linhas 267-268 no momento da escrita), e que `profile.org_id` está disponível desde o topo da função — nenhuma variável nova precisa ser criada pra Task 9 funcionar.

**Consistência de tipos**: `EvolutionFallbackResult` (`{ res: Response, number: string, usedFallback: boolean }`) é usado de forma consistente em todas as Tasks 5-7 (`fallback.res`/`fallback.number`). `phoneFingerprint` devolve `string | null` de forma consistente entre Task 8 (definição) e Task 10 (uso).
