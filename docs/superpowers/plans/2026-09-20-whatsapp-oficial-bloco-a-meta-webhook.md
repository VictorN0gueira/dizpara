# Bloco A — Webhook de entrada `meta-whatsapp-webhook` Implementation Plan

> **STATUS: CONCLUÍDO em 2026-09-20.** 14 tasks implementadas, revisadas (spec-compliance + segurança) e deployadas em produção. Testado ao vivo na org "DizPara Admin": mensagem recebida → `whatsapp_messages` (inbound) → IA qualificadora rodou com histórico real → lead resolvido corretamente; campanha de teste → outbound gravado (valida a correção crítica da Task 12) → recibo de entrega preenchido pelo webhook (Task 10). Achado real ao vivo: `phone_number_quality_update` é field distinto de `account_update`, corrigido em commit de acompanhamento. Detalhe completo no header do macro plan (`~/.claude/plans/eventual-toasting-diffie.md`, seção "Bloco A").

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Criar a Edge Function `meta-whatsapp-webhook` que recebe eventos da API oficial da Meta (mensagem recebida, recibo de entrega, atualização de qualidade/limite, status de template) e faz o canal oficial se comportar como o canal Evolution já se comporta hoje — hoje o canal Meta é mudo: nada que chega dele existe pro sistema (sem resposta no Kanban, sem recibo, sem IA qualificadora, sem opt-out).

**Architecture:** Uma Edge Function nova (`supabase/functions/meta-whatsapp-webhook/`) espelha o contrato observável de `supabase/functions/whatsapp-webhook/index.ts` (a referência Evolution, 1102 linhas) — mesmas linhas em `whatsapp_messages`, mesmas 3 camadas de opt-out, mesmas duas chamadas ao `trigger-processor`, mesma correlação de recibo via `campaign_recipients.wa_message_id`. Reusa 100% sem alteração: `findLead`, `detectOptOutSignal`, `applyDeclaredIntentUpdate`, `increment_lead_score` (RPC), `checkAndConsumeAiQuota`/`logAiUsage`, `whatsapp_webhook_dedup`, `check_webhook_rate_limit`. Escreve novo, porque o payload da Meta tem formato totalmente diferente do Baileys/Evolution: um módulo de extração puro (`extract-meta.ts`, paralelo a `whatsapp-webhook/extract.ts`), validação de assinatura HMAC (a Evolution usa segredo simples por instância; a Meta assina o corpo inteiro), e download de mídia em 2 passos (a Evolution manda base64 inline; a Meta manda um `media_id` que precisa de duas chamadas autenticadas). Uma lacuna crítica achada na pesquisa desta sessão é corrigida junto: hoje **nenhum envio via `sendViaMetaOfficial` grava a mensagem em `whatsapp_messages`** — o canal Evolution só tem histórico outbound porque a própria Evolution ecoa de volta a mensagem que a empresa mandou (`fromMe: true`), mecanismo que a API oficial da Meta não tem. Sem corrigir isso, o agente de IA qualificador veria só metade da conversa no canal Meta.

**Tech Stack:** Deno Edge Functions (Supabase self-hosted), TypeScript, Web Crypto API (`crypto.subtle`) para HMAC-SHA256.

---

## Antes de começar — decisões de escopo e fatos confirmados nesta sessão

**Pesquisa real, não suposição.** Todo o texto abaixo foi confirmado relendo o código vivo do repositório (`whatsapp-webhook/index.ts` inteiro, `extract.ts` inteiro, `_shared/whatsapp/*`, migrations 014, 081, 307, 347, 489, 515-520, `supabase/config.toml`, `docs/ENV.md`) nesta mesma sessão, através de um agente de pesquisa dedicado + leituras diretas de verificação. Números de linha citados são do estado do repo em 2026-09-20 — como de costume, se algo não bater exatamente no momento de implementar, localizar pelo CONTEÚDO, não insistir cegamente na linha.

1. **`meta-whatsapp-webhook` não existe ainda** — nem parcialmente. Não há spec/plan anterior no repo pra essa parte (só Fase 0/1/2, que já viraram Bloco 0/B).

2. **Mensagens interativas (botão/lista) ficam FORA de escopo deste bloco.** `sendViaMetaOfficial` (`_shared/whatsapp/provider.ts`) só manda texto/mídia — nenhuma campanha ou automação Meta envia botão ainda (decisão do Bloco B: "nunca cai em interativa, não suportada"). Sem envio de interativa, não existe `campaigns.interactive`/`campaign_steps.interactive` gravado pra uma instância Meta, e portanto não há como um `interactive.button_reply`/`list_reply` real chegar num teste ao vivo hoje. O webhook ainda assim precisa RECONHECER esses tipos de mensagem (pra não cair num "unsupported" genérico e perder o evento) e gravar a linha em `whatsapp_messages` com o texto do clique — mas a resolução de `campaign_button_events`/`resolveButtonIntent` fica adiada pro bloco que trouxer envio de interativa via Meta (fora do escopo macro atual).

3. **Achado crítico da pesquisa — outbound nunca é gravado em `whatsapp_messages` pro canal Meta.** Confirmado por grep: nenhum dos 4 call-sites de `sendViaMetaOfficial` (`trigger-processor/index.ts:834`, `flow-processor/index.ts:1017`, `send-whatsapp/index.ts:1506` e `:2424` aprox. — linhas podem ter se movido desde o Bloco B, localizar pelo conteúdo) grava em `whatsapp_messages`; eles só chamam `logTransactionalSend` (observabilidade admin, não histórico de conversa) e/ou atualizam `campaign_recipients`. No canal Evolution isso nunca foi um problema porque a própria Evolution ecoa (`fromMe: true`) a mensagem enviada de volta pro webhook, que grava o outbound (`whatsapp-webhook/index.ts:297-307`). **A API oficial da Meta não tem esse eco** — ela só manda `statuses[]` (sent/delivered/read/failed), nunca reenvia o conteúdo. Sem corrigir isso, `trigger-processor`'s `actionAiQualifyLead` (usa `whatsapp_messages` pra montar o histórico de conversa e decidir se reavalia um lead já `qualificado`) veria só o lado do lead, nunca o que a empresa disse — pior qualificação, sem ninguém perceber. Este plano corrige isso na Task 12 (todos os 4 call-sites passam a gravar o outbound no momento do envio bem-sucedido).

4. **`account_update` (qualidade/limite) tem shape menos documentado no repo.** Diferente de `messages`/`statuses` (extremamente estáveis e documentados pela Meta), os nomes exatos de campo pra `quality_rating`/`messaging_limit_tier` dentro do evento `account_update` não estão confirmados em nenhum código deste repositório (colunas já existem em `whatsapp_instances`, mas nunca foram escritas por webhook nenhum). A Task 11 trata esse evento de forma defensiva (múltiplos nomes de campo tentados via optional chaining, nunca lança se o formato não bater) e pede confirmação contra um evento real durante o teste ao vivo (Task 14) antes de considerar fechado.

5. **Segredos**: `META_APP_SECRET` já existe e já é lido por `meta-embedded-signup-callback` — reusar o MESMO valor (é o segredo do app Meta, não muda por função). `META_WEBHOOK_VERIFY_TOKEN` é um segredo NOVO que **nós escolhemos** (string aleatória) — só usado no handshake `GET` de configuração do webhook no painel da Meta. Os dois já estão documentados em `docs/ENV.md:50-53` (mencionados, mas nunca lidos por código real ainda). Gerar e configurar o `META_WEBHOOK_VERIFY_TOKEN` é parte da Task 14 (deploy), igual ao padrão já usado pro `config_id` do Bloco 0.

6. **Próxima migration livre: `521`** (confirmado via `ls supabase/migrations | tail`). Este plano não precisa de nenhuma migration nova — todas as tabelas necessárias (`whatsapp_messages`, `whatsapp_webhook_dedup`, `campaign_recipients.wa_message_id/delivered_at/read_at`, `whatsapp_instances.quality_rating/messaging_limit_tier`, `whatsapp_templates.status/rejection_reason`) já existem.

7. **`supabase/config.toml`** — o comentário no topo do arquivo já avisa que `verify_jwt` por função nunca é lido no modo self-hosted (SFTP + `docker compose restart functions`, nunca `supabase functions deploy`); o bloco ainda é adicionado por documentação/intenção, seguindo o padrão do `[functions.whatsapp-webhook]` já existente. O controle real de autenticação é a lógica interna da função (handshake + HMAC).

---

## Estrutura de arquivos

- **Criar** `supabase/functions/meta-whatsapp-webhook/index.ts` — handler principal (`Deno.serve`).
- **Criar** `supabase/functions/meta-whatsapp-webhook/extract-meta.ts` — parsing puro do payload da Meta (tipos, funções de extração), paralelo a `whatsapp-webhook/extract.ts`.
- **Criar** `supabase/functions/meta-whatsapp-webhook/extract-meta.test.ts` — testes das funções puras acima.
- **Criar** `supabase/functions/_shared/whatsapp/verify-signature.ts` — HMAC-SHA256 puro, reutilizável por qualquer webhook Meta futuro.
- **Criar** `supabase/functions/_shared/whatsapp/verify-signature.test.ts`.
- **Modificar** `supabase/functions/_shared/whatsapp/meta.ts` — adiciona `metaGraphGet` (a única função hoje é `metaGraphPost`).
- **Modificar** `supabase/functions/_shared/whatsapp/provider.ts` — adiciona `markMetaMessageAsRead`.
- **Modificar** `supabase/functions/trigger-processor/index.ts`, `flow-processor/index.ts`, `send-whatsapp/index.ts` (2 pontos) — gravar outbound em `whatsapp_messages` nos 4 call-sites de `sendViaMetaOfficial`.
- **Modificar** `supabase/config.toml` — novo bloco `[functions.meta-whatsapp-webhook]`.

---

### Task 1: `metaGraphGet` — GET autenticado na Graph API (necessário pra baixar mídia)

**Files:**
- Modify: `supabase/functions/_shared/whatsapp/meta.ts`

Hoje `meta.ts` só exporta `metaGraphPost`. Baixar mídia recebida exige dois GETs autenticados: `GET /{media-id}` (retorna metadados + URL temporária) e depois `GET <url>` (a URL em si, ainda com `Authorization: Bearer` — armadilha documentada no CLAUDE.md: "a URL temporária TAMBÉM exige Bearer, é o erro nº 1 dessa API").

- [x] **Step 1: Ler o arquivo atual pra confirmar que bate com o esperado**

Confirme que `supabase/functions/_shared/whatsapp/meta.ts` tem exatamente este conteúdo (34 linhas):

```typescript
const META_GRAPH_VERSION = Deno.env.get('META_GRAPH_VERSION') ?? 'v21.0'
const GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`
const FETCH_TIMEOUT_MS = 15_000

export interface MetaGraphResult {
  ok: boolean
  status: number
  rawBody: string
}

export async function metaGraphPost(path: string, accessToken: string, body: unknown): Promise<MetaGraphResult> {
  try {
    const res = await fetch(`${GRAPH_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    const rawBody = await res.text()
    return { ok: res.ok, status: res.status, rawBody }
  } catch (e) {
    return { ok: false, status: 0, rawBody: e instanceof Error ? e.message : String(e) }
  }
}
```

Se divergir, pare e reporte NEEDS_CONTEXT com o diff encontrado.

- [x] **Step 2: Adicionar `metaGraphGet` e `fetchBinaryWithBearer`**

Substitua o arquivo inteiro por:

```typescript
const META_GRAPH_VERSION = Deno.env.get('META_GRAPH_VERSION') ?? 'v21.0'
const GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`
const FETCH_TIMEOUT_MS = 15_000

export interface MetaGraphResult {
  ok: boolean
  status: number
  rawBody: string
}

export async function metaGraphPost(path: string, accessToken: string, body: unknown): Promise<MetaGraphResult> {
  try {
    const res = await fetch(`${GRAPH_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    const rawBody = await res.text()
    return { ok: res.ok, status: res.status, rawBody }
  } catch (e) {
    return { ok: false, status: 0, rawBody: e instanceof Error ? e.message : String(e) }
  }
}

// GET autenticado num path da Graph API (ex.: `/{media-id}` pra pegar metadados
// de mídia recebida — `{ url, mime_type, sha256, file_size }`). Path relativo,
// igual ao metaGraphPost — a GRAPH_BASE é sempre prefixada aqui dentro.
export async function metaGraphGet(path: string, accessToken: string): Promise<MetaGraphResult> {
  try {
    const res = await fetch(`${GRAPH_BASE}${path}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    const rawBody = await res.text()
    return { ok: res.ok, status: res.status, rawBody }
  } catch (e) {
    return { ok: false, status: 0, rawBody: e instanceof Error ? e.message : String(e) }
  }
}

export interface MetaBinaryResult {
  ok: boolean
  status: number
  bytes?: Uint8Array
  errorText?: string
}

// Segundo passo do download de mídia: a URL retornada por metaGraphGet('/{media-id}', ...)
// é temporária (~5min) e AINDA exige Bearer — armadilha confirmada real (CLAUDE.md
// deste projeto): "a URL temporária TAMBÉM exige Authorization: Bearer". Sem isso a
// Meta responde 401 numa URL que parece pública.
export async function fetchBinaryWithBearer(url: string, accessToken: string, maxBytes: number): Promise<MetaBinaryResult> {
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    if (!res.ok) {
      return { ok: false, status: res.status, errorText: await res.text().catch(() => '') }
    }
    const buf = await res.arrayBuffer()
    if (buf.byteLength > maxBytes) {
      return { ok: false, status: res.status, errorText: `mídia excede o limite de ${maxBytes} bytes (${buf.byteLength})` }
    }
    return { ok: true, status: res.status, bytes: new Uint8Array(buf) }
  } catch (e) {
    return { ok: false, status: 0, errorText: e instanceof Error ? e.message : String(e) }
  }
}
```

- [x] **Step 3: `deno check` comparado ao baseline**

```bash
git stash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/meta.ts 2>&1 | grep -c '\[ERROR\]' > /tmp/baseline_count.txt
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/meta.ts 2>&1 | grep -c '\[ERROR\]' > /tmp/after_count.txt
diff /tmp/baseline_count.txt /tmp/after_count.txt
```
Expected: sem diferença.

- [x] **Step 4: Commit**

```bash
git add supabase/functions/_shared/whatsapp/meta.ts
git commit -m "feat(whatsapp): adiciona metaGraphGet e fetchBinaryWithBearer pra download de mídia

Prepara o terreno pro Bloco A (webhook meta-whatsapp-webhook): baixar
mídia recebida da Meta exige 2 GETs autenticados (metadados + binário),
diferente do metaGraphPost (só POST) que já existia.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 2: `markMetaMessageAsRead` — marcar mensagem recebida como lida

**Files:**
- Modify: `supabase/functions/_shared/whatsapp/provider.ts`

O equivalente Meta de `PUT /chat/markMessageAsRead/{instance}` (Evolution) é `POST /{phone_number_id}/messages` com `{ messaging_product: 'whatsapp', status: 'read', message_id: '<wamid>' }` — já usa `metaGraphPost`, que já existe.

- [x] **Step 1: Adicionar a função ao final de `provider.ts`**

Localize o final do arquivo (depois do fechamento de `sendViaMetaOfficial`):

```typescript
  return { ok: true, status: res.status, waMessageId }
}
```

Adicione logo depois:

```typescript

export interface MarkAsReadResult {
  ok: boolean
  status: number
  rawError?: string
}

// Marca uma mensagem recebida como lida (check azul duplo) — equivalente
// Meta do `PUT /chat/markMessageAsRead/{instance}` da Evolution
// (whatsapp-webhook/index.ts:673-708). messageId é o wamid da mensagem
// INBOUND que chegou no webhook (não o wamid de uma mensagem que nós enviamos).
// deno-lint-ignore no-explicit-any
export async function markMetaMessageAsRead(supabase: any, instanceId: string, phoneNumberId: string, messageId: string): Promise<MarkAsReadResult> {
  const { data: accessToken, error: tokenError } = await supabase.rpc('get_meta_token', { p_instance_id: instanceId })
  if (tokenError || !accessToken) {
    return { ok: false, status: 0, rawError: tokenError ? tokenError.message ?? String(tokenError) : 'Token de acesso da Meta não encontrado' }
  }
  const res = await metaGraphPost(`/${encodeURIComponent(phoneNumberId)}/messages`, accessToken as string, {
    messaging_product: 'whatsapp',
    status: 'read',
    message_id: messageId,
  })
  return { ok: res.ok, status: res.status, rawError: res.ok ? undefined : res.rawBody }
}
```

- [x] **Step 2: `deno check` comparado ao baseline**

```bash
git stash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/provider.ts 2>&1 | grep -c '\[ERROR\]' > /tmp/baseline_count.txt
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/provider.ts 2>&1 | grep -c '\[ERROR\]' > /tmp/after_count.txt
diff /tmp/baseline_count.txt /tmp/after_count.txt
```
Expected: sem diferença.

- [x] **Step 3: Commit**

```bash
git add supabase/functions/_shared/whatsapp/provider.ts
git commit -m "feat(whatsapp): adiciona markMetaMessageAsRead

Equivalente Meta do markMessageAsRead da Evolution -- prepara o
terreno pro Bloco A (webhook), que vai marcar mensagens recebidas
como lidas igual ao canal Evolution já faz.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 3: `verify-signature.ts` — validação HMAC-SHA256 do webhook (TDD)

**Files:**
- Create: `supabase/functions/_shared/whatsapp/verify-signature.ts`
- Test: `supabase/functions/_shared/whatsapp/verify-signature.test.ts`

A Meta assina o corpo INTEIRO de cada POST com HMAC-SHA256 usando o App Secret, no header `X-Hub-Signature-256: sha256=<hex>`. Isso é diferente do segredo por-instância da Evolution (comparação direta de string) — aqui é HMAC sobre o corpo cru, tem que ser calculado, não só comparado.

- [x] **Step 1: Escrever o teste primeiro**

Crie `supabase/functions/_shared/whatsapp/verify-signature.test.ts`:

```typescript
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { computeMetaSignature, verifyMetaSignature } from './verify-signature.ts'

Deno.test('computeMetaSignature - calcula HMAC-SHA256 correto (vetor conhecido)', async () => {
  // Vetor de teste do próprio RFC 4231 (HMAC-SHA256 test case 1, adaptado):
  // key = "key", data = "The quick brown fox jumps over the lazy dog"
  // resultado esperado (hex) é publicamente conhecido e estável.
  const sig = await computeMetaSignature('The quick brown fox jumps over the lazy dog', 'key')
  assertEquals(sig, 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd')
})

Deno.test('verifyMetaSignature - aceita assinatura correta no formato sha256=<hex>', async () => {
  const body = '{"test":"payload"}'
  const secret = 'meu-app-secret'
  const hex = await computeMetaSignature(body, secret)
  const ok = await verifyMetaSignature(body, `sha256=${hex}`, secret)
  assertEquals(ok, true)
})

Deno.test('verifyMetaSignature - rejeita assinatura errada', async () => {
  const ok = await verifyMetaSignature('{"test":"payload"}', 'sha256=0000000000000000000000000000000000000000000000000000000000000000', 'meu-app-secret')
  assertEquals(ok, false)
})

Deno.test('verifyMetaSignature - rejeita header sem o prefixo "sha256="', async () => {
  const body = '{"test":"payload"}'
  const secret = 'meu-app-secret'
  const hex = await computeMetaSignature(body, secret)
  const ok = await verifyMetaSignature(body, hex, secret) // faltando "sha256="
  assertEquals(ok, false)
})

Deno.test('verifyMetaSignature - rejeita header nulo/vazio', async () => {
  const ok1 = await verifyMetaSignature('{"a":1}', null, 'secret')
  const ok2 = await verifyMetaSignature('{"a":1}', '', 'secret')
  assertEquals(ok1, false)
  assertEquals(ok2, false)
})

Deno.test('verifyMetaSignature - corpo alterado em 1 byte invalida a assinatura', async () => {
  const secret = 'meu-app-secret'
  const hex = await computeMetaSignature('{"amount":100}', secret)
  const ok = await verifyMetaSignature('{"amount":900}', `sha256=${hex}`, secret)
  assertEquals(ok, false)
})
```

- [x] **Step 2: Rodar o teste pra confirmar que falha (o módulo ainda não existe)**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/verify-signature.test.ts`
Expected: erro de módulo não encontrado (`Module not found "./verify-signature.ts"`).

- [x] **Step 3: Implementar `verify-signature.ts`**

```typescript
// Validação de assinatura HMAC-SHA256 dos webhooks da Meta
// (X-Hub-Signature-256: sha256=<hex>, assinando o corpo CRU do POST com o
// App Secret). Puro Web Crypto (crypto.subtle) -- sem dependência externa.
//
// Comparação em tempo constante: usar === entre hex strings vazaria timing
// (early-exit no primeiro caractere diferente). timingSafeEqual byte a byte
// evita isso -- mesmo princípio já usado em whatsapp-webhook/index.ts pro
// segredo por-instância da Evolution.

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

/** Calcula o HMAC-SHA256 de `body` com `secret`, retorna hex minúsculo. */
export async function computeMetaSignature(body: string, secret: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(body))
  return Array.from(new Uint8Array(sigBuf))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * Confere o header `X-Hub-Signature-256` contra o corpo CRU do request.
 * `body` precisa ser o texto exato recebido (nunca re-serializar um JSON já
 * parseado -- reordenar chaves ou mudar espaçamento invalida a assinatura).
 */
export async function verifyMetaSignature(body: string, signatureHeader: string | null, secret: string): Promise<boolean> {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false
  const receivedHex = signatureHeader.slice('sha256='.length)
  const expectedHex = await computeMetaSignature(body, secret)
  return timingSafeEqual(receivedHex, expectedHex)
}
```

- [x] **Step 4: Rodar o teste pra confirmar que passa**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/_shared/whatsapp/verify-signature.test.ts`
Expected: `ok | 6 passed | 0 failed`.

- [x] **Step 5: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/_shared/whatsapp/verify-signature.ts
```
Expected: 0 erros (arquivo novo, sem baseline).

- [x] **Step 6: Commit**

```bash
git add supabase/functions/_shared/whatsapp/verify-signature.ts supabase/functions/_shared/whatsapp/verify-signature.test.ts
git commit -m "feat(whatsapp): adiciona validação HMAC-SHA256 do webhook da Meta

Módulo puro (Web Crypto, sem dependência externa) pra validar o header
X-Hub-Signature-256 -- a Meta assina o corpo inteiro do POST com o App
Secret, diferente do segredo por-instância simples da Evolution.
Comparação em tempo constante (timingSafeEqual), mesmo padrão já usado
pro webhook Evolution.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 4: `extract-meta.ts` — parsing puro do payload da Meta (TDD)

**Files:**
- Create: `supabase/functions/meta-whatsapp-webhook/extract-meta.ts`
- Test: `supabase/functions/meta-whatsapp-webhook/extract-meta.test.ts`

Paralelo a `whatsapp-webhook/extract.ts`, mas pro shape da Meta Cloud API (`entry[].changes[].value`), que é achatado e explicitamente tipado por `messages[].type` (`text`, `image`, `audio`, `video`, `document`, `sticker`, `location`, `contacts`, `button`, `interactive`, `system`, `unsupported`) — bem mais simples de discriminar que o shape implícito do Baileys.

- [x] **Step 1: Escrever os testes primeiro**

Crie `supabase/functions/meta-whatsapp-webhook/extract-meta.test.ts`:

```typescript
import { assertEquals } from 'https://deno.land/std@0.208.0/testing/asserts.ts'
import { extractMessageBody, extractMediaInfo, type MetaMessage } from './extract-meta.ts'

Deno.test('extractMessageBody - texto simples', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'text', text: { body: 'Olá' } }
  assertEquals(extractMessageBody(msg), 'Olá')
})

Deno.test('extractMessageBody - imagem com legenda', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'image', image: { id: 'media1', mime_type: 'image/jpeg', caption: 'Foto da loja' } }
  assertEquals(extractMessageBody(msg), 'Foto da loja')
})

Deno.test('extractMessageBody - imagem sem legenda retorna vazio (placeholder decidido no chamador)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'image', image: { id: 'media1', mime_type: 'image/jpeg' } }
  assertEquals(extractMessageBody(msg), '')
})

Deno.test('extractMessageBody - clique em botão de resposta rápida (interactive.button_reply)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'btn_1', title: 'Quero saber mais' } } }
  assertEquals(extractMessageBody(msg), 'Quero saber mais')
})

Deno.test('extractMessageBody - clique em item de lista (interactive.list_reply)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'row_1', title: 'Plano Pro', description: 'R$ 97/mês' } } }
  assertEquals(extractMessageBody(msg), 'Plano Pro')
})

Deno.test('extractMessageBody - clique em botão de template (type=button)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'button', button: { text: 'Sim, quero', payload: 'SIM_QUERO' } }
  assertEquals(extractMessageBody(msg), 'Sim, quero')
})

Deno.test('extractMessageBody - localização vira texto descritivo', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'location', location: { latitude: -8.05, longitude: -34.9, name: 'Recife Antigo' } }
  assertEquals(extractMessageBody(msg), 'Recife Antigo')
})

Deno.test('extractMessageBody - localização sem nome usa coordenadas', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'location', location: { latitude: -8.05, longitude: -34.9 } }
  assertEquals(extractMessageBody(msg), '[localização: -8.05, -34.9]')
})

Deno.test('extractMessageBody - tipo não suportado retorna vazio', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'unsupported' }
  assertEquals(extractMessageBody(msg), '')
})

Deno.test('extractMediaInfo - áudio retorna id/mime_type/isVoiceNote', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'audio', audio: { id: 'media2', mime_type: 'audio/ogg; codecs=opus', voice: true } }
  assertEquals(extractMediaInfo(msg), { mediaId: 'media2', mimeType: 'audio/ogg; codecs=opus', isAudio: true })
})

Deno.test('extractMediaInfo - imagem retorna mediaId mas isAudio false', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'image', image: { id: 'media3', mime_type: 'image/png' } }
  assertEquals(extractMediaInfo(msg), { mediaId: 'media3', mimeType: 'image/png', isAudio: false })
})

Deno.test('extractMediaInfo - mensagem de texto retorna null (sem mídia)', () => {
  const msg: MetaMessage = { from: '5581999999999', id: 'wamid.1', timestamp: '1', type: 'text', text: { body: 'oi' } }
  assertEquals(extractMediaInfo(msg), null)
})
```

- [x] **Step 2: Rodar pra confirmar que falha**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/meta-whatsapp-webhook/extract-meta.test.ts`
Expected: módulo não encontrado.

- [x] **Step 3: Implementar `extract-meta.ts`**

```typescript
// Helpers puros de leitura do payload da Meta Cloud API -- paralelo a
// whatsapp-webhook/extract.ts (que trata o shape Baileys/Evolution). Shape
// confirmado pela documentação estável da Meta Cloud API (webhooks de
// mensagem): entry[].changes[].value.messages[], cada item com um `type`
// explícito que discrimina o resto do payload -- bem mais simples que o
// shape implícito do Baileys, que exige checar qual campo opcional existe.

export interface MetaTextMessage { body: string }
export interface MetaMediaMessage { id: string; mime_type: string; caption?: string; sha256?: string; filename?: string }
export interface MetaAudioMessage extends MetaMediaMessage { voice?: boolean }
export interface MetaLocationMessage { latitude: number; longitude: number; name?: string; address?: string }
export interface MetaContactMessage { name?: { formatted_name?: string } }
export interface MetaButtonReply { id: string; title: string }
export interface MetaListReply { id: string; title: string; description?: string }
export interface MetaInteractive {
  type: 'button_reply' | 'list_reply'
  button_reply?: MetaButtonReply
  list_reply?: MetaListReply
}
export interface MetaTemplateButtonClick { text?: string; payload?: string }

export type MetaMessageType =
  | 'text' | 'image' | 'video' | 'audio' | 'document' | 'sticker'
  | 'location' | 'contacts' | 'button' | 'interactive' | 'system' | 'unsupported'

export interface MetaMessage {
  from: string
  id: string
  timestamp: string
  type: MetaMessageType
  text?: MetaTextMessage
  image?: MetaMediaMessage
  video?: MetaMediaMessage
  audio?: MetaAudioMessage
  document?: MetaMediaMessage
  sticker?: MetaMediaMessage
  location?: MetaLocationMessage
  contacts?: MetaContactMessage[]
  button?: MetaTemplateButtonClick
  interactive?: MetaInteractive
}

export interface MetaStatus {
  id: string
  status: 'sent' | 'delivered' | 'read' | 'failed'
  timestamp: string
  recipient_id: string
  errors?: Array<{ code?: number; title?: string; message?: string }>
}

/**
 * Extrai o texto legível de uma mensagem recebida, pra gravar em
 * whatsapp_messages.body. Mensagens sem representação textual óbvia (mídia
 * sem legenda, tipo não suportado) retornam string vazia -- o chamador
 * decide o placeholder (mesma divisão de responsabilidade do extractBody
 * da Evolution, que também retorna '' nesses casos).
 */
export function extractMessageBody(msg: MetaMessage): string {
  switch (msg.type) {
    case 'text':
      return msg.text?.body ?? ''
    case 'image':
    case 'video':
    case 'document':
    case 'sticker':
      return msg[msg.type]?.caption ?? ''
    case 'button':
      return msg.button?.text ?? ''
    case 'interactive':
      if (msg.interactive?.type === 'button_reply') return msg.interactive.button_reply?.title ?? ''
      if (msg.interactive?.type === 'list_reply') return msg.interactive.list_reply?.title ?? ''
      return ''
    case 'location': {
      const loc = msg.location
      if (!loc) return ''
      return loc.name ?? `[localização: ${loc.latitude}, ${loc.longitude}]`
    }
    case 'contacts': {
      const names = (msg.contacts ?? []).map(c => c.name?.formatted_name).filter(Boolean)
      return names.length ? `[contato: ${names.join(', ')}]` : ''
    }
    default:
      return ''
  }
}

export interface MetaMediaInfo {
  mediaId: string
  mimeType: string
  isAudio: boolean
}

/** Retorna dados de mídia (pra download em 2 passos) ou null se a mensagem não tem mídia. */
export function extractMediaInfo(msg: MetaMessage): MetaMediaInfo | null {
  const mediaTypes: MetaMessageType[] = ['image', 'video', 'audio', 'document', 'sticker']
  if (!mediaTypes.includes(msg.type)) return null
  const media = msg[msg.type as 'image' | 'video' | 'audio' | 'document' | 'sticker']
  if (!media) return null
  return { mediaId: media.id, mimeType: media.mime_type, isAudio: msg.type === 'audio' }
}

/** true se a mensagem é um clique estruturado (botão/lista/template) -- nunca deve passar pelo regex de opt-out por texto. */
export function isStructuredReply(msg: MetaMessage): boolean {
  return msg.type === 'button' || msg.type === 'interactive'
}
```

- [x] **Step 4: Rodar pra confirmar que passa**

Run: `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions/meta-whatsapp-webhook/extract-meta.test.ts`
Expected: `ok | 12 passed | 0 failed`.

- [x] **Step 5: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/meta-whatsapp-webhook/extract-meta.ts
```
Expected: 0 erros.

- [x] **Step 6: Commit**

```bash
git add supabase/functions/meta-whatsapp-webhook/extract-meta.ts supabase/functions/meta-whatsapp-webhook/extract-meta.test.ts
git commit -m "feat(whatsapp): adiciona parsing puro do payload da Meta (extract-meta.ts)

Paralelo a whatsapp-webhook/extract.ts, pro shape da Meta Cloud API --
mensagens[].type explícito discrimina o resto do payload, bem mais
simples que o shape implícito do Baileys/Evolution.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 5: Esqueleto da Edge Function — handshake GET + validação POST + config.toml

**Files:**
- Create: `supabase/functions/meta-whatsapp-webhook/index.ts`
- Modify: `supabase/config.toml`

- [x] **Step 1: Adicionar o bloco no `config.toml`**

Localize o bloco existente:

```toml
# Webhook endpoints chamados por serviços externos: não validar JWT (segurança via lógica interna)
[functions.whatsapp-webhook]
verify_jwt = false
```

Substitua por:

```toml
# Webhook endpoints chamados por serviços externos: não validar JWT (segurança via lógica interna)
[functions.whatsapp-webhook]
verify_jwt = false

[functions.meta-whatsapp-webhook]
verify_jwt = false
```

- [x] **Step 2: Criar o esqueleto de `index.ts`**

```typescript
// Webhook de entrada da API oficial do WhatsApp (Meta Cloud API). Espelha o
// contrato observável de whatsapp-webhook/index.ts (canal Evolution) --
// mesmas linhas em whatsapp_messages, mesmas 3 camadas de opt-out, mesmas
// chamadas ao trigger-processor -- mas o payload/autenticação são
// completamente diferentes (ver extract-meta.ts e _shared/whatsapp/verify-signature.ts).
//
// Autenticação em 2 mecanismos:
//   GET  -- handshake de configuração do webhook no painel da Meta
//           (hub.mode/hub.verify_token/hub.challenge)
//   POST -- toda entrega real de evento, assinada com HMAC-SHA256
//           (X-Hub-Signature-256), corpo inteiro, com o App Secret.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { verifyMetaSignature } from '../_shared/whatsapp/verify-signature.ts'
import { logError } from '../_shared/log-error.ts'
import { reportToSentry } from '../_shared/sentry-report.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const META_APP_SECRET = Deno.env.get('META_APP_SECRET')
const META_WEBHOOK_VERIFY_TOKEN = Deno.env.get('META_WEBHOOK_VERIFY_TOKEN')

// Content-Length acima disso é rejeitado ANTES de qualquer processamento --
// mesmo guard de whatsapp-webhook/index.ts:59-62 (defesa contra amplificação
// de custo/DoS num endpoint público sem autenticação prévia).
const MAX_BODY_BYTES = 256_000

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: CORS })
  }

  // ─── GET: handshake de verificação do webhook (configurado 1x no painel da Meta) ───
  if (req.method === 'GET') {
    const url = new URL(req.url)
    const mode = url.searchParams.get('hub.mode')
    const token = url.searchParams.get('hub.verify_token') ?? ''
    const challenge = url.searchParams.get('hub.challenge') ?? ''

    if (!META_WEBHOOK_VERIFY_TOKEN) {
      console.error('[meta-whatsapp-webhook] META_WEBHOOK_VERIFY_TOKEN não configurado')
      return new Response('Server misconfigured', { status: 500 })
    }
    if (mode === 'subscribe' && token === META_WEBHOOK_VERIFY_TOKEN) {
      return new Response(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } })
    }
    // Token errado ou mode diferente -- nunca revelar o motivo específico.
    return new Response('Forbidden', { status: 403 })
  }

  if (req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 })
  }

  // ─── Guard de tamanho ANTES de qualquer outra coisa ───
  const contentLength = Number(req.headers.get('content-length') ?? '0')
  if (contentLength > MAX_BODY_BYTES) {
    return new Response('Payload too large', { status: 413 })
  }

  if (!META_APP_SECRET) {
    console.error('[meta-whatsapp-webhook] META_APP_SECRET não configurado')
    return new Response('Server misconfigured', { status: 500 })
  }

  // Corpo CRU -- a assinatura é sobre os bytes exatos recebidos, nunca sobre
  // um JSON re-serializado (reordenar chaves invalida o HMAC).
  const rawBody = await req.text()
  const signatureHeader = req.headers.get('x-hub-signature-256')
  const isValid = await verifyMetaSignature(rawBody, signatureHeader, META_APP_SECRET)
  if (!isValid) {
    // Mesma decisão do webhook Evolution (index.ts:107-126): nunca revelar
    // que a assinatura estava errada -- responde 200 "silencioso" igual ao
    // caso de instância não encontrada, pra não dar sinal a quem só está
    // testando a URL.
    return new Response(JSON.stringify({ ok: true }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  }

  let payload: unknown
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return new Response(JSON.stringify({ error: 'invalid JSON' }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } })
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  try {
    // Roteamento real vem na Task 6 -- por ora só confirma que chegou.
    console.log('[meta-whatsapp-webhook] evento recebido e assinatura validada')
    return new Response(JSON.stringify({ ok: true }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  } catch (err) {
    await reportToSentry(err, { functionName: 'meta-whatsapp-webhook' })
    await logError(supabase, { functionName: 'meta-whatsapp-webhook', error: err })
    return new Response(JSON.stringify({ error: 'internal error' }), { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } })
  }
})
```

- [x] **Step 3: Verificar a assinatura de `reportToSentry` antes de confiar na chamada acima**

Rode: `grep -n "export.*function reportToSentry" supabase/functions/_shared/sentry-report.ts`. Se a assinatura for diferente de `reportToSentry(err, { functionName })` (ex.: não aceita um segundo argumento, ou tem nome de parâmetro diferente), ajuste a chamada acima pra bater com a assinatura real — não adivinhe, leia o arquivo primeiro.

- [x] **Step 4: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/meta-whatsapp-webhook/index.ts
```
Expected: 0 erros novos (arquivo novo — qualquer erro aqui é real, não há baseline pra comparar).

- [x] **Step 5: Commit**

```bash
git add supabase/functions/meta-whatsapp-webhook/index.ts supabase/config.toml
git commit -m "feat(whatsapp): esqueleto do webhook meta-whatsapp-webhook (handshake + assinatura)

GET responde o handshake de configuração do painel da Meta
(hub.verify_token/hub.challenge). POST valida X-Hub-Signature-256
(HMAC-SHA256 sobre o corpo cru) antes de processar qualquer coisa --
falha de assinatura responde 200 silencioso, mesmo padrão de
segurança-por-obscuridade já usado no webhook Evolution. Guard de
tamanho (256KB) antes de qualquer autenticação.

Roteamento de eventos real vem nas próximas tasks.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 6: Resolução de instância, dedup e rate limit

**Files:**
- Modify: `supabase/functions/meta-whatsapp-webhook/index.ts`

Reusa `whatsapp_webhook_dedup` (PK composta `(org_id, external_id)`) e a RPC `check_webhook_rate_limit` — as duas já existem e são agnósticas de provedor.

- [x] **Step 1: Adicionar a resolução de instância + rate limit logo após o parse do JSON**

Localize:

```typescript
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  try {
    // Roteamento real vem na Task 6 -- por ora só confirma que chegou.
    console.log('[meta-whatsapp-webhook] evento recebido e assinatura validada')
    return new Response(JSON.stringify({ ok: true }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  } catch (err) {
```

Substitua por:

```typescript
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  try {
    const entries = (payload as { entry?: MetaWebhookEntry[] }).entry ?? []

    for (const entry of entries) {
      for (const change of entry.changes ?? []) {
        const value = change.value
        const phoneNumberId = value?.metadata?.phone_number_id
        if (!phoneNumberId) continue // account_update e outros campos não têm metadata.phone_number_id -- tratado na Task 11

        const { data: instance } = await supabase
          .from('whatsapp_instances')
          .select('id, org_id, phone_number_id')
          .eq('phone_number_id', phoneNumberId)
          .eq('provider', 'meta_official')
          .maybeSingle()

        // Instância não encontrada -- nunca revelar isso na resposta (mesmo
        // padrão do webhook Evolution: silencioso, sem indicar existência).
        if (!instance) continue

        // Rate limit por instância -- reusa check_webhook_rate_limit, mesma
        // RPC do webhook Evolution, bucket próprio pra não competir com
        // Evolution numa instalação híbrida (não deveria colidir de qualquer
        // forma, já que instance_id é diferente, mas o nome do bucket deixa
        // explícito qual canal gerou o tráfego em métricas futuras).
        const { data: rateOk, error: rateErr } = await supabase.rpc('check_webhook_rate_limit', {
          p_instance_id: instance.id, p_kind: 'meta_message', p_limit: 120,
        })
        if (rateErr) {
          console.error('[meta-whatsapp-webhook] check_webhook_rate_limit falhou:', rateErr.message)
          return new Response(JSON.stringify({ error: 'rate limit check failed' }), { status: 503, headers: { ...CORS, 'Content-Type': 'application/json' } })
        }
        if (rateOk === false) {
          continue // não processa este change, mas responde 200 no final (não aciona retry da Meta)
        }

        await routeChange(supabase, instance.id, instance.org_id, phoneNumberId, change)
      }
    }

    return new Response(JSON.stringify({ ok: true }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  } catch (err) {
```

- [x] **Step 2: Adicionar os tipos do payload e a função `routeChange` (placeholder até a Task 7) no topo do arquivo, antes de `Deno.serve`**

Localize:

```typescript
// Content-Length acima disso é rejeitado ANTES de qualquer processamento --
// mesmo guard de whatsapp-webhook/index.ts:59-62 (defesa contra amplificação
// de custo/DoS num endpoint público sem autenticação prévia).
const MAX_BODY_BYTES = 256_000
```

Substitua por:

```typescript
// Content-Length acima disso é rejeitado ANTES de qualquer processamento --
// mesmo guard de whatsapp-webhook/index.ts:59-62 (defesa contra amplificação
// de custo/DoS num endpoint público sem autenticação prévia).
const MAX_BODY_BYTES = 256_000

// Shape estável da Meta Cloud API pra qualquer tipo de evento de webhook --
// `field` diz qual sub-shape `value` tem (messages, statuses, account_update,
// message_template_status_update). Ver tabela completa na Task 7.
interface MetaWebhookValue {
  messaging_product?: string
  metadata?: { display_phone_number?: string; phone_number_id?: string }
  contacts?: Array<{ profile?: { name?: string }; wa_id?: string }>
  messages?: unknown[]
  statuses?: unknown[]
  [key: string]: unknown
}
interface MetaWebhookChange {
  value: MetaWebhookValue
  field: string
}
interface MetaWebhookEntry {
  id: string
  changes?: MetaWebhookChange[]
}

// deno-lint-ignore no-explicit-any
async function routeChange(supabase: any, instanceId: string, orgId: string, phoneNumberId: string, change: MetaWebhookChange): Promise<void> {
  // Implementado na Task 7 (messages/statuses) e Task 11 (account_update/template).
  console.log(`[meta-whatsapp-webhook] change field=${change.field} instance=${instanceId} (roteamento pendente)`)
}
```

- [x] **Step 3: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/meta-whatsapp-webhook/index.ts
```
Expected: 0 erros.

- [x] **Step 4: Commit**

```bash
git add supabase/functions/meta-whatsapp-webhook/index.ts
git commit -m "feat(whatsapp): resolucao de instancia + rate limit no webhook Meta

Resolve a instancia por phone_number_id (indice unico ja existe,
migration 515) em vez de instance_name -- diferenca central em relacao
ao webhook Evolution. Reusa check_webhook_rate_limit (mesma RPC,
bucket 'meta_message' proprio). Nao revela existencia da instancia
nem motivo de rate-limit na resposta, mesmo padrao do webhook Evolution.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 7: Mensagem recebida — texto, com todas as 3 camadas de opt-out e paridade com o trigger-processor

**Files:**
- Modify: `supabase/functions/meta-whatsapp-webhook/index.ts`

Este é o núcleo do Bloco A. Reusa sem alterar: `findLead` (precisa ser copiado — hoje vive dentro de `whatsapp-webhook/index.ts`, não é exportado de lugar nenhum reutilizável; ver Step 1), `detectOptOutSignal`, `increment_lead_score` (RPC), `applyDeclaredIntentUpdate` (idem — copiar).

- [x] **Step 1: Copiar `findLead` e `applyDeclaredIntentUpdate` pro arquivo novo (não são exportadas de `whatsapp-webhook`, e duplicá-las é mais seguro que importar entre Edge Functions — cada função Deno self-hosted é isolada, sem import cross-function)**

Adicione ao final de `supabase/functions/meta-whatsapp-webhook/index.ts` (depois de `routeChange`, antes de `Deno.serve`):

```typescript
// Copiado de whatsapp-webhook/index.ts:1050-1102 (não exportado de lá --
// Edge Functions self-hosted não importam entre si). Puro em termos de
// payload (recebe telefone já normalizado + org_id), reusável sem alteração.
async function findLead(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  phone: string,
  orgId: string,
): Promise<{ id: string; unsubscribed_whatsapp: boolean } | null> {
  const digits = phone.replace(/\D/g, '')
  const withoutDDI = digits.length >= 12 && digits.startsWith('55') ? digits.slice(2) : digits
  const ddd = withoutDDI.slice(0, 2)
  const subscriber = withoutDDI.slice(2)
  const candidates = new Set<string>([digits, withoutDDI])
  if (subscriber.length === 9 && subscriber.startsWith('9')) {
    const without9 = subscriber.slice(1)
    candidates.add(`55${ddd}${without9}`)
    candidates.add(`${ddd}${without9}`)
  } else if (subscriber.length === 8) {
    const with9 = `9${subscriber}`
    candidates.add(`55${ddd}${with9}`)
    candidates.add(`${ddd}${with9}`)
  }
  const { data } = await supabase
    .from('leads')
    .select('id, unsubscribed_whatsapp')
    .eq('org_id', orgId)
    .in('phone_digits', Array.from(candidates))
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (!data) return null
  return { id: data.id, unsubscribed_whatsapp: data.unsubscribed_whatsapp ?? false }
}

// Copiado de whatsapp-webhook/index.ts:888-924 -- pura em termos de payload,
// reusável sem alteração. Não é exercitada de verdade nesta versão do Bloco
// A (nenhuma campanha/automação Meta envia botão ainda -- ver "Antes de
// começar" item 2), mas mantida pronta pra quando envio de interativa via
// Meta existir, sem precisar duplicar de novo depois.
// deno-lint-ignore no-explicit-any
async function applyDeclaredIntentUpdate(
  supabase: any,
  leadId: string,
  orgId: string,
  intent: 'interessado' | 'sem_interesse' | 'talvez' | 'falar_humano',
): Promise<void> {
  if (intent === 'interessado') {
    await supabase.from('leads').update({ status: 'qualificado' }).eq('id', leadId).eq('org_id', orgId).neq('status', 'vendido')
    await supabase.rpc('increment_lead_score', { p_lead_id: leadId, p_delta: 30, p_factor: 'botao_interessado' })
      .then(() => {}, (e: unknown) => console.error('[declared-intent] increment_lead_score falhou:', e))
  } else if (intent === 'sem_interesse') {
    await supabase.from('leads').update({ status: 'descartado' }).eq('id', leadId).eq('org_id', orgId).neq('status', 'vendido')
  } else if (intent === 'falar_humano') {
    await supabase.from('leads').update({ status: 'em_contato' }).eq('id', leadId).eq('org_id', orgId).eq('status', 'novo')
  }
  // 'talvez' não muda status -- só fica registrado em campaign_button_events.
}
```

- [x] **Step 2: Verificar a assinatura EXATA de `applyDeclaredIntentUpdate` antes de prosseguir**

Rode: `sed -n '888,924p' supabase/functions/whatsapp-webhook/index.ts`. Compare linha a linha com a cópia acima. Se houver qualquer divergência (ex.: um `neq('status', 'vendido')` a mais/a menos, um branch de intent extra), ajuste a cópia acima pra bater EXATAMENTE com o original — este é código de regra de negócio (irreversibilidade de status "vendido"), não pode divergir por engano.

- [x] **Step 3: Adicionar o handler de mensagens (`handleMessages`) e ligar no `routeChange`**

Localize:

```typescript
// deno-lint-ignore no-explicit-any
async function routeChange(supabase: any, instanceId: string, orgId: string, phoneNumberId: string, change: MetaWebhookChange): Promise<void> {
  // Implementado na Task 7 (messages/statuses) e Task 11 (account_update/template).
  console.log(`[meta-whatsapp-webhook] change field=${change.field} instance=${instanceId} (roteamento pendente)`)
}
```

Substitua por:

```typescript
// deno-lint-ignore no-explicit-any
async function routeChange(supabase: any, instanceId: string, orgId: string, phoneNumberId: string, change: MetaWebhookChange): Promise<void> {
  if (change.field !== 'messages') {
    console.log(`[meta-whatsapp-webhook] change field=${change.field} instance=${instanceId} (tratado em outra task ou ignorado)`)
    return
  }
  const value = change.value
  if (Array.isArray(value.messages) && value.messages.length > 0) {
    await handleMessages(supabase, value.messages as MetaMessage[], instanceId, orgId, phoneNumberId)
  }
  if (Array.isArray(value.statuses) && value.statuses.length > 0) {
    // Implementado na Task 10.
    console.log(`[meta-whatsapp-webhook] ${value.statuses.length} status(es) recebido(s), roteamento pendente (Task 10)`)
  }
}

const OPT_OUT = /\b(pare|parar|cancela|cancelar|descadastrar?|descadastra|sair da lista|me tira|me tire|me remove|me exclui|remover|unsubscribe|stop)\b/i

// deno-lint-ignore no-explicit-any
async function handleMessages(supabase: any, messages: MetaMessage[], instanceId: string, orgId: string, phoneNumberId: string): Promise<void> {
  for (const msg of messages) {
    const phone = msg.from // já vem em E.164 sem "+" (ex.: "5581999999999") -- sem normalizePhone/@s.whatsapp.net como na Evolution
    if (!phone) continue

    // Dedup atômico -- mesma tabela/padrão do webhook Evolution
    // (whatsapp-webhook/index.ts:252-284). wamid é sempre presente na Meta
    // (diferente da Evolution, que às vezes manda key.id nulo).
    const { error: dedupErr } = await supabase.from('whatsapp_webhook_dedup').insert({ org_id: orgId, external_id: msg.id })
    if (dedupErr) continue // unique_violation = evento já processado

    const lead = await findLead(supabase, phone, orgId)
    if (!lead) continue // CRM de prospecção -- nunca cria lead a partir de mensagem recebida

    const isStructured = isStructuredReply(msg)
    const body = extractMessageBody(msg)
    const sentAtIso = new Date(Number(msg.timestamp) * 1000).toISOString()

    // ─── Camada 1: regex direto de opt-out (só roda se NÃO for clique estruturado) ───
    if (!isStructured && OPT_OUT.test(body)) {
      await supabase.from('leads').update({
        unsubscribed_whatsapp: true,
        notes: `[Auto] Pediu pra parar via WhatsApp em ${new Date().toLocaleString('pt-BR')}: "${body}"`,
      }).eq('id', lead.id)
      await supabase.from('whatsapp_messages').insert({
        org_id: orgId, instance_id: instanceId, lead_id: lead.id, phone,
        direction: 'inbound', body, external_id: msg.id, status: 'delivered', sent_at: sentAtIso,
      })
      await supabase.from('notifications').insert({
        org_id: orgId, title: 'Lead pediu pra parar (WhatsApp)',
        body: `Um lead pediu pra parar de receber mensagens: "${body.slice(0, 100)}"`,
        type: 'warning', link: `/leads/${lead.id}`,
      })
      continue
    }

    // ─── Camada 2: já estava opt-out (evita reprocessar automação em race condition) ───
    if (lead.unsubscribed_whatsapp) {
      await supabase.from('whatsapp_messages').insert({
        org_id: orgId, instance_id: instanceId, lead_id: lead.id, phone,
        direction: 'inbound', body, external_id: msg.id, status: 'delivered', sent_at: sentAtIso,
      })
      continue
    }

    // ─── Camada 3: heurística sem regex exato (detectOptOutSignal) ───
    if (!isStructured) {
      const signal = detectOptOutSignal(body)
      if (signal?.confidence === 'alta') {
        await supabase.from('leads').update({
          contact_pause_at: new Date().toISOString(),
          contact_pause_reason: `Sinal de opt-out (${signal.category}): "${signal.matchedPhrase}"`,
        }).eq('id', lead.id)
        await supabase.from('notifications').insert({
          org_id: orgId, title: 'Possível pedido de parada (WhatsApp)',
          body: `Sinal de opt-out detectado, contato pausado pra revisão: "${body.slice(0, 100)}"`,
          type: 'warning', link: `/leads/${lead.id}`,
        })
      } else if (signal?.confidence === 'media') {
        await supabase.from('leads').update({
          contact_flag_at: new Date().toISOString(),
          contact_flag_reason: `Sinal ambíguo (${signal.category}): "${signal.matchedPhrase}"`,
        }).eq('id', lead.id)
      }
    }

    // ─── Sentinela de engajamento: pontua resposta, mas não se foi opt-out ───
    if (!isStructured) {
      supabase.rpc('increment_lead_score', { p_lead_id: lead.id, p_delta: 20, p_factor: 'whatsapp_replied' })
        .then(() => {}, (e: unknown) => console.error('[meta-whatsapp-webhook] increment_lead_score falhou:', e))
    }

    // ─── INSERT canônico (mesmo shape de whatsapp-webhook/index.ts:657-667) ───
    const finalBody = body || (extractMediaInfo(msg) ? '[mídia]' : '')
    await supabase.from('whatsapp_messages').insert({
      org_id: orgId, instance_id: instanceId, lead_id: lead.id, phone,
      direction: 'inbound', body: finalBody, external_id: msg.id, status: 'delivered', sent_at: sentAtIso,
    })

    // ─── Guard anti-flood -- mesmo padrão de whatsapp-webhook/index.ts:725-739 ───
    const tenSecondsAgo = new Date(Date.now() - 10_000).toISOString()
    const { count: recentInboundCount } = await supabase
      .from('whatsapp_messages')
      .select('id', { count: 'exact', head: true })
      .eq('lead_id', lead.id).eq('instance_id', instanceId)
      .eq('direction', 'inbound').gte('sent_at', tenSecondsAgo)
    if ((recentInboundCount ?? 0) > 3) continue

    // ─── Chamada ao trigger-processor (message_received, awaited) ───
    const internalToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN')
    if (internalToken) {
      try {
        await fetch(`${SUPABASE_URL}/functions/v1/trigger-processor`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-internal-token': internalToken },
          body: JSON.stringify({ event: 'message_received', lead_id: lead.id, org_id: orgId, message: finalBody }),
          signal: AbortSignal.timeout(20_000),
        })
      } catch (e) {
        console.error('[meta-whatsapp-webhook] chamada a trigger-processor (message_received) falhou:', e)
      }
    }

    // ─── Marcar como lida (fire-and-forget, delay 2-8s) ───
    const readDelayMs = 2000 + Math.floor(Math.random() * 6000)
    const markAsReadTask = (async () => {
      await new Promise(r => setTimeout(r, readDelayMs))
      try {
        await markMetaMessageAsRead(supabase, instanceId, phoneNumberId, msg.id)
      } catch { /* best-effort */ }
    })()
    // deno-lint-ignore no-explicit-any
    const edgeRuntime = (globalThis as any).EdgeRuntime as { waitUntil?: (p: Promise<unknown>) => void } | undefined
    if (edgeRuntime?.waitUntil) edgeRuntime.waitUntil(markAsReadTask)
    else markAsReadTask.catch(() => {})
  }
}
```

- [x] **Step 4: Adicionar os imports novos no topo do arquivo**

Localize:

```typescript
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { verifyMetaSignature } from '../_shared/whatsapp/verify-signature.ts'
import { logError } from '../_shared/log-error.ts'
import { reportToSentry } from '../_shared/sentry-report.ts'
```

Substitua por:

```typescript
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { verifyMetaSignature } from '../_shared/whatsapp/verify-signature.ts'
import { markMetaMessageAsRead } from '../_shared/whatsapp/provider.ts'
import { detectOptOutSignal } from '../_shared/optOutDetection.ts'
import { logError } from '../_shared/log-error.ts'
import { reportToSentry } from '../_shared/sentry-report.ts'
import { extractMessageBody, extractMediaInfo, isStructuredReply, type MetaMessage } from './extract-meta.ts'
```

- [x] **Step 5: Confirmar as colunas `contact_pause_at`/`contact_pause_reason`/`contact_flag_at`/`contact_flag_reason` existem em `leads`**

Rode: `grep -n "contact_pause_at\|contact_flag_at" supabase/migrations/*.sql | head -5`. Se os nomes de coluna reais forem diferentes, ajuste o Step 3 acima pra usar os nomes certos — não adivinhe.

- [x] **Step 6: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/meta-whatsapp-webhook/index.ts
```
Expected: 0 erros.

- [x] **Step 7: Commit**

```bash
git add supabase/functions/meta-whatsapp-webhook/index.ts
git commit -m "feat(whatsapp): webhook Meta trata mensagem recebida (texto) com paridade total

Copia findLead/applyDeclaredIntentUpdate de whatsapp-webhook/index.ts
(nao exportadas, Edge Functions self-hosted nao importam entre si).
Reusa sem alteracao: detectOptOutSignal, increment_lead_score,
whatsapp_webhook_dedup. Implementa as 3 camadas de opt-out (regex
direto, ja-opt-out, heuristica), guard anti-flood, INSERT canonico em
whatsapp_messages, chamada ao trigger-processor (message_received) e
marcar-como-lida fire-and-forget -- mesmo contrato observavel do canal
Evolution. Midia/audio ficam pra proxima task.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 8: Mídia recebida — download em 2 passos + transcrição de áudio

**Files:**
- Modify: `supabase/functions/meta-whatsapp-webhook/index.ts`

- [x] **Step 1: Adicionar `transcribeMetaAudio` (clonado da parte reutilizável de `transcribeAudio` da Evolution — só o trecho de obtenção do binário muda)**

Adicione antes de `handleMessages`:

```typescript
const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY')
const MAX_AUDIO_BYTES = 5 * 1024 * 1024 // 5MB -- mesmo limite do canal Evolution (whatsapp-webhook/index.ts:990)

// Clonado da parte reutilizável de transcribeAudio (whatsapp-webhook/index.ts:937-1048)
// -- cota de IA, chamada ao Whisper e log de custo são idênticos; só a
// OBTENÇÃO do áudio muda (Meta: GET /{media-id} -> URL temporária -> GET
// autenticado, nunca base64 inline como a Evolution manda).
// deno-lint-ignore no-explicit-any
async function transcribeMetaAudio(supabase: any, orgId: string, instanceId: string, mediaId: string, mimeType: string): Promise<string | null> {
  if (!OPENAI_API_KEY) {
    console.warn('[meta-whatsapp-webhook][transcribe] OPENAI_API_KEY não configurado -- áudio ignorado')
    return null
  }

  // Peso fixo de 0.2 (piso usado pro canal Evolution) -- a Meta não manda
  // duração do áudio nos metadados de mídia, diferente do payload da
  // Evolution (audioMessage.seconds). Sem duração pra calibrar o peso real,
  // usar o piso é a opção conservadora (nunca subestima o custo).
  const quota = await checkAndConsumeAiQuota(supabase, orgId, 0.2)
  if (!quota.ok) {
    console.warn(`[meta-whatsapp-webhook][transcribe] cota de IA esgotada -- org=${orgId} reason=${quota.reason}`)
    return null
  }

  try {
    const { data: accessToken, error: tokenError } = await supabase.rpc('get_meta_token', { p_instance_id: instanceId })
    if (tokenError || !accessToken) {
      console.warn('[meta-whatsapp-webhook][transcribe] token da Meta indisponível')
      return null
    }

    const metaRes = await metaGraphGet(`/${encodeURIComponent(mediaId)}`, accessToken as string)
    if (!metaRes.ok) {
      console.warn(`[meta-whatsapp-webhook][transcribe] GET /{media-id} retornou ${metaRes.status}`)
      return null
    }
    const mediaMeta = JSON.parse(metaRes.rawBody) as { url?: string }
    if (!mediaMeta.url) {
      console.warn('[meta-whatsapp-webhook][transcribe] resposta de metadados sem url')
      return null
    }

    const binaryRes = await fetchBinaryWithBearer(mediaMeta.url, accessToken as string, MAX_AUDIO_BYTES)
    if (!binaryRes.ok || !binaryRes.bytes) {
      console.warn(`[meta-whatsapp-webhook][transcribe] download do áudio falhou: ${binaryRes.errorText}`)
      return null
    }

    const cleanMime = mimeType.split(';')[0].trim()
    const ext = cleanMime.split('/')[1] ?? 'ogg'
    const audioBlob = new Blob([binaryRes.bytes], { type: cleanMime })

    const form = new FormData()
    form.append('file', audioBlob, `audio.${ext}`)
    form.append('model', 'whisper-1')
    form.append('language', 'pt')
    form.append('response_format', 'verbose_json')

    const whisperRes = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
      body: form,
      signal: AbortSignal.timeout(30_000),
    })
    if (!whisperRes.ok) {
      const errText = await whisperRes.text().catch(() => '')
      console.error(`[meta-whatsapp-webhook][transcribe] Whisper retornou ${whisperRes.status}: ${errText.slice(0, 200)}`)
      return null
    }

    const whisperJson = await whisperRes.json() as { text?: string; duration?: number }
    const transcript = whisperJson.text?.trim() ?? ''
    await logAiUsage(supabase, {
      orgId, usageSite: 'whatsapp_audio_transcription', provider: 'openai', model: 'whisper-1',
      audioSeconds: whisperJson.duration,
    })
    return transcript || null
  } catch (err) {
    await logError(supabase, { functionName: 'meta-whatsapp-webhook', error: err, orgId })
    console.error('[meta-whatsapp-webhook][transcribe] erro inesperado:', err instanceof Error ? err.message : String(err))
    return null
  }
}
```

- [x] **Step 2: Ligar a transcrição em `handleMessages` — substituir o cálculo de `finalBody`**

Localize:

```typescript
    // ─── INSERT canônico (mesmo shape de whatsapp-webhook/index.ts:657-667) ───
    const finalBody = body || (extractMediaInfo(msg) ? '[mídia]' : '')
```

Substitua por:

```typescript
    // ─── Transcrição de áudio (se aplicável) antes do INSERT canônico ───
    const mediaInfo = extractMediaInfo(msg)
    let finalBody = body
    if (!finalBody && mediaInfo?.isAudio) {
      const transcript = await transcribeMetaAudio(supabase, orgId, instanceId, mediaInfo.mediaId, mediaInfo.mimeType)
      finalBody = transcript ?? '[áudio]'
    } else if (!finalBody && mediaInfo) {
      finalBody = '[mídia]'
    }
```

- [x] **Step 3: Adicionar os imports novos**

Localize:

```typescript
import { extractMessageBody, extractMediaInfo, isStructuredReply, type MetaMessage } from './extract-meta.ts'
```

Substitua por:

```typescript
import { extractMessageBody, extractMediaInfo, isStructuredReply, type MetaMessage } from './extract-meta.ts'
import { metaGraphGet, fetchBinaryWithBearer } from '../_shared/whatsapp/meta.ts'
import { checkAndConsumeAiQuota } from '../_shared/aiQuota.ts'
import { logAiUsage } from '../_shared/log-ai-usage.ts'
```

- [x] **Step 4: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/meta-whatsapp-webhook/index.ts
```
Expected: 0 erros.

- [x] **Step 5: Commit**

```bash
git add supabase/functions/meta-whatsapp-webhook/index.ts
git commit -m "feat(whatsapp): webhook Meta baixa e transcreve audio recebido

Download em 2 passos (GET /{media-id} -> url temporaria -> GET
autenticado com Bearer nos dois -- armadilha real documentada no
CLAUDE.md: a url temporaria TAMBEM exige Bearer). Reusa cota de IA
(checkAndConsumeAiQuota) e chamada ao Whisper identicas ao canal
Evolution -- so a obtencao do binario muda.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 9: Suite completa de testes + `deno check` do arquivo inteiro

**Files:** nenhum novo — só verificação.

- [x] **Step 1: Rodar a suíte completa**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions
```
Expected: nenhum teste quebrado em relação ao baseline anterior ao Bloco A (462 passed antes do Bloco A + os novos testes das Tasks 3-4 — confira a contagem exata rodando antes de começar esta task e comparando).

- [x] **Step 2: `deno check` do arquivo principal, comparado ao que já foi verificado tarefa a tarefa**

```bash
deno check --config supabase/functions/deno.json supabase/functions/meta-whatsapp-webhook/index.ts supabase/functions/meta-whatsapp-webhook/extract-meta.ts
```
Expected: 0 erros (arquivos novos, sem baseline de erro pré-existente — qualquer erro aqui precisa ser corrigido, não é "erro pré-existente aceitável" como nos arquivos grandes antigos).

- [x] **Step 3: Se algum teste quebrou ou apareceu erro novo, corrigir antes de prosseguir. Não há commit nesta task se tudo já estiver verde (é uma checagem, não uma mudança de código) — se algo precisar de correção, faça o fix e commite normalmente com uma mensagem descrevendo o que quebrou.**

---

### Task 10: Recibos de entrega — `statuses[]` → `campaign_recipients`

**Files:**
- Modify: `supabase/functions/meta-whatsapp-webhook/index.ts`

- [x] **Step 1: Adicionar `handleStatuses` e ligar no `routeChange`**

Localize:

```typescript
  if (Array.isArray(value.statuses) && value.statuses.length > 0) {
    // Implementado na Task 10.
    console.log(`[meta-whatsapp-webhook] ${value.statuses.length} status(es) recebido(s), roteamento pendente (Task 10)`)
  }
```

Substitua por:

```typescript
  if (Array.isArray(value.statuses) && value.statuses.length > 0) {
    await handleStatuses(supabase, value.statuses as MetaStatus[], orgId)
  }
```

Adicione a função `handleStatuses` antes de `handleMessages`:

```typescript
// Correlaciona recibos de entrega com campaign_recipients via wa_message_id
// -- mesmo padrão de whatsapp-webhook/index.ts:196-235 (handleMessagesUpdate),
// incluindo a transição forward-only via .is(campo, null) no UPDATE (nunca
// sobrescreve um ack já registrado) e o escopo obrigatório por org_id
// (Fase 8.9 do projeto: keyId/wamid pode colidir entre orgs diferentes).
// deno-lint-ignore no-explicit-any
async function handleStatuses(supabase: any, statuses: MetaStatus[], orgId: string): Promise<void> {
  for (const st of statuses) {
    if (!st.id || !st.status) continue

    if (st.status === 'delivered' || st.status === 'read') {
      await supabase.from('campaign_recipients')
        .update({ delivered_at: new Date().toISOString() })
        .eq('wa_message_id', st.id).eq('org_id', orgId).is('delivered_at', null)
    }
    if (st.status === 'read') {
      await supabase.from('campaign_recipients')
        .update({ read_at: new Date().toISOString() })
        .eq('wa_message_id', st.id).eq('org_id', orgId).is('read_at', null)
    }
    if (st.status === 'failed') {
      const rawError = JSON.stringify(st.errors ?? [])
      const kind = classifyMetaError(rawError)
      await supabase.from('campaign_recipients')
        .update({ status: 'falhou', error_kind: kind, error_msg: st.errors?.[0]?.message ?? 'Falha reportada pela Meta' })
        .eq('wa_message_id', st.id).eq('org_id', orgId).neq('status', 'enviado')
      // .neq('status', 'enviado'): nunca reverter um recipient que já tinha
      // sido processado como sucesso local -- 'failed' assíncrono da Meta
      // chegando depois só atualiza recipients que ainda não foram
      // marcados como terminal por outro caminho.
    }
  }
}
```

- [x] **Step 2: Adicionar o import de `classifyMetaError`**

Localize:

```typescript
import { extractMessageBody, extractMediaInfo, isStructuredReply, type MetaMessage } from './extract-meta.ts'
import { metaGraphGet, fetchBinaryWithBearer } from '../_shared/whatsapp/meta.ts'
```

Substitua por:

```typescript
import { extractMessageBody, extractMediaInfo, isStructuredReply, type MetaMessage, type MetaStatus } from './extract-meta.ts'
import { metaGraphGet, fetchBinaryWithBearer } from '../_shared/whatsapp/meta.ts'
import { classifyMetaError } from '../_shared/whatsapp/meta-errors.ts'
```

`MetaStatus` já foi definido em `extract-meta.ts` na Task 4 — confirme que a interface está lá (`export interface MetaStatus { id, status, timestamp, recipient_id, errors? }`); se por acaso não estiver, adicione-a em `extract-meta.ts` antes de prosseguir.

- [x] **Step 3: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/meta-whatsapp-webhook/index.ts
```
Expected: 0 erros.

- [x] **Step 4: Commit**

```bash
git add supabase/functions/meta-whatsapp-webhook/index.ts
git commit -m "feat(whatsapp): webhook Meta trata recibos de entrega (statuses[])

Correlaciona com campaign_recipients via wa_message_id, escopado por
org_id (colisao de wamid entre orgs e um risco real ja documentado no
canal Evolution). Transicao forward-only via .is(campo, null) --
nunca sobrescreve um ack ja registrado. Falha classificada via
classifyMetaError, nunca reverte um recipient ja marcado 'enviado'.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 11: `account_update` (qualidade/limite) e `message_template_status_update`

**Files:**
- Modify: `supabase/functions/meta-whatsapp-webhook/index.ts`

**Atenção:** o shape exato de `account_update` pra `quality_rating`/`messaging_limit_tier` não está confirmado em nenhum código deste repositório (ver "Antes de começar" item 4) — esta task escreve parsing DEFENSIVO (nunca lança se o campo não bater) e marca explicitamente pra confirmar contra um evento real na Task 14.

- [x] **Step 1: Adicionar os dois handlers e ligar no `routeChange`**

Localize:

```typescript
  if (change.field !== 'messages') {
    console.log(`[meta-whatsapp-webhook] change field=${change.field} instance=${instanceId} (tratado em outra task ou ignorado)`)
    return
  }
```

Substitua por:

```typescript
  if (change.field === 'account_update') {
    await handleAccountUpdate(supabase, instanceId, change.value)
    return
  }
  if (change.field === 'message_template_status_update') {
    await handleTemplateStatusUpdate(supabase, instanceId, change.value)
    return
  }
  if (change.field !== 'messages') {
    console.log(`[meta-whatsapp-webhook] change field=${change.field} instance=${instanceId} (ignorado -- fora do escopo do Bloco A)`)
    return
  }
```

Adicione os dois handlers antes de `handleStatuses`:

```typescript
// ATENÇÃO: shape de account_update pra quality_rating/messaging_limit_tier
// NÃO está confirmado contra um evento real da Meta neste projeto (ver
// "Antes de começar" item 4 do plano do Bloco A) -- parsing deliberadamente
// tolerante (optional chaining em todo campo), nunca lança se o formato não
// bater com o esperado. Confirmar contra o payload real no teste ao vivo
// (Task 14) e ajustar os nomes de campo se necessário.
// deno-lint-ignore no-explicit-any
async function handleAccountUpdate(supabase: any, instanceId: string, value: Record<string, unknown>): Promise<void> {
  const qualityRating = (value as { current_limit?: string; quality_rating?: string }).quality_rating ?? null
  const messagingLimitTier = (value as { current_limit?: string }).current_limit ?? null
  if (!qualityRating && !messagingLimitTier) {
    console.warn('[meta-whatsapp-webhook] account_update recebido sem quality_rating/current_limit reconhecível -- payload real:', JSON.stringify(value).slice(0, 500))
    return
  }
  const patch: Record<string, string> = {}
  if (qualityRating) patch.quality_rating = qualityRating
  if (messagingLimitTier) patch.messaging_limit_tier = messagingLimitTier
  await supabase.from('whatsapp_instances').update(patch).eq('id', instanceId)
}

// deno-lint-ignore no-explicit-any
async function handleTemplateStatusUpdate(supabase: any, instanceId: string, value: Record<string, unknown>): Promise<void> {
  const v = value as { message_template_id?: number; event?: string; reason?: string }
  if (!v.message_template_id) return
  const statusMap: Record<string, string> = {
    APPROVED: 'approved', REJECTED: 'rejected', PENDING: 'pending',
    PAUSED: 'paused', DISABLED: 'disabled',
  }
  const status = v.event ? (statusMap[v.event] ?? null) : null
  if (!status) {
    console.warn(`[meta-whatsapp-webhook] message_template_status_update com event não mapeado: "${v.event}"`)
    return
  }
  await supabase.from('whatsapp_templates')
    .update({ status, rejection_reason: v.reason ?? null })
    .eq('meta_template_id', String(v.message_template_id))
    .eq('instance_id', instanceId)
}
```

- [x] **Step 2: Confirmar as colunas `whatsapp_templates.meta_template_id`/`instance_id`/`status`/`rejection_reason` existem exatamente com esses nomes**

Rode: `grep -n "CREATE TABLE.*whatsapp_templates" -A 30 supabase/migrations/516_whatsapp_official_tables.sql`. Compare os nomes de coluna reais com os usados no `UPDATE` acima — ajuste se divergir.

- [x] **Step 3: `deno check`**

```bash
deno check --config supabase/functions/deno.json supabase/functions/meta-whatsapp-webhook/index.ts
```
Expected: 0 erros.

- [x] **Step 4: Commit**

```bash
git add supabase/functions/meta-whatsapp-webhook/index.ts
git commit -m "feat(whatsapp): webhook Meta captura qualidade/limite e status de template

account_update (quality_rating/messaging_limit_tier em
whatsapp_instances) e message_template_status_update (status/
rejection_reason em whatsapp_templates) -- so captura de dado bruto,
sem reacao automatica (pausar campanha em qualidade vermelha etc fica
pro Bloco E). Parsing de account_update deliberadamente defensivo --
shape exato ainda nao confirmado contra evento real, ver nota no
codigo e teste ao vivo da Task 14.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 12: Corrigir a lacuna crítica — gravar outbound em `whatsapp_messages` nos 4 call-sites de `sendViaMetaOfficial`

**Files:**
- Modify: `supabase/functions/trigger-processor/index.ts`
- Modify: `supabase/functions/flow-processor/index.ts`
- Modify: `supabase/functions/send-whatsapp/index.ts` (2 pontos — modo multi e modo legado)

Sem isso, o agente de IA qualificador nunca vê o lado "empresa" da conversa no canal Meta (achado crítico da pesquisa, "Antes de começar" item 3). Cada call-site grava a linha outbound logo após confirmar sucesso (`result.ok === true`), reusando o `waMessageId` já retornado.

- [x] **Step 1: `trigger-processor/index.ts` — localizar o call-site**

Localize (procure por `const result = await sendViaMetaOfficial(supabase, {` dentro de `actionSendWhatsApp`):

```typescript
    const result = await sendViaMetaOfficial(supabase, {
      instanceId: inst.id,
      phoneNumberId: inst.phone_number_id ?? '',
      to: number,
      text: message,
      mediaUrl: payload.media_url,
      mediaType: payload.media_type || undefined,
    })
    if (!result.ok) {
      const kind = classifyMetaError(result.rawError ?? '')
      console.error(`[actionSendWhatsApp] Meta API retornou ${result.status} (kind=${kind}):`, result.rawError)
      await logTransactionalSend(supabase, {
        channel: 'whatsapp', sendType: 'trigger_action', orgId: trigger.org_id, recipient: number,
        status: 'failed', errorMessage: `Meta API error: ${result.status}`,
        metadata: { trigger_id: trigger.id, trigger_name: trigger.name, error_kind: kind },
      })
      throw new Error(`Meta API error: ${result.status}`)
    }
    await logTransactionalSend(supabase, {
      channel: 'whatsapp', sendType: 'trigger_action', orgId: trigger.org_id, recipient: number,
      status: 'sent', metadata: { trigger_id: trigger.id, trigger_name: trigger.name, wa_message_id: result.waMessageId },
    })
    return
```

Substitua por (adiciona o INSERT em `whatsapp_messages` logo após confirmar sucesso, antes do `logTransactionalSend` de sucesso):

```typescript
    const result = await sendViaMetaOfficial(supabase, {
      instanceId: inst.id,
      phoneNumberId: inst.phone_number_id ?? '',
      to: number,
      text: message,
      mediaUrl: payload.media_url,
      mediaType: payload.media_type || undefined,
    })
    if (!result.ok) {
      const kind = classifyMetaError(result.rawError ?? '')
      console.error(`[actionSendWhatsApp] Meta API retornou ${result.status} (kind=${kind}):`, result.rawError)
      await logTransactionalSend(supabase, {
        channel: 'whatsapp', sendType: 'trigger_action', orgId: trigger.org_id, recipient: number,
        status: 'failed', errorMessage: `Meta API error: ${result.status}`,
        metadata: { trigger_id: trigger.id, trigger_name: trigger.name, error_kind: kind },
      })
      throw new Error(`Meta API error: ${result.status}`)
    }
    // WhatsApp API Oficial (Bloco A): a Meta nunca ecoa de volta a mensagem
    // que a própria empresa mandou (diferente da Evolution, que ecoa
    // fromMe:true e é assim que o canal Evolution grava outbound hoje) --
    // sem gravar aqui, o histórico de conversa que o agente de IA
    // qualificador usa (trigger-processor:actionAiQualifyLead) fica cego
    // pro lado "empresa" no canal Meta. Ver docs/superpowers/plans/
    // 2026-09-20-whatsapp-oficial-bloco-a-meta-webhook.md, item 3.
    await supabase.from('whatsapp_messages').insert({
      org_id: trigger.org_id, instance_id: inst.id, lead_id: lead.id, phone: number,
      direction: 'outbound', body: message, external_id: result.waMessageId ?? null,
      status: 'delivered', sent_at: new Date().toISOString(),
    }).then(({ error }: { error: unknown }) => {
      if (error) console.error('[actionSendWhatsApp] falha ao gravar outbound em whatsapp_messages:', error)
    })
    await logTransactionalSend(supabase, {
      channel: 'whatsapp', sendType: 'trigger_action', orgId: trigger.org_id, recipient: number,
      status: 'sent', metadata: { trigger_id: trigger.id, trigger_name: trigger.name, wa_message_id: result.waMessageId },
    })
    return
```

Confirme que a variável `lead` (usada em `lead.id` acima) está em escopo neste ponto da função — releia o início de `actionSendWhatsApp` pra confirmar o nome exato da variável do lead (pode ser `lead`, `leadData`, etc.); se o nome for diferente, ajuste.

- [x] **Step 2: `flow-processor/index.ts` — localizar o call-site**

Localize (dentro do bloco `if (instance.provider === 'meta_official')`):

```typescript
              const result = await sendViaMetaOfficial(supabase, {
                instanceId,
                phoneNumberId: instance.phone_number_id ?? '',
                to: number,
                text: message,
                mediaUrl: mediaUrl || undefined,
                mediaType: (mediaType || undefined) as 'image' | 'video' | 'document' | 'audio' | undefined,
              })
              if (!result.ok) {
                const kind = classifyMetaError(result.rawError ?? '')
                throw new Error(`Meta API error: ${result.status} (${kind})`)
              }
              await logTransactionalSend(supabase, {
                channel: 'whatsapp', sendType: 'flow_action', orgId, recipient: number, status: 'sent',
                metadata: { flow_id: flowId, node_id: node.id, wa_message_id: result.waMessageId },
              })
```

Substitua por:

```typescript
              const result = await sendViaMetaOfficial(supabase, {
                instanceId,
                phoneNumberId: instance.phone_number_id ?? '',
                to: number,
                text: message,
                mediaUrl: mediaUrl || undefined,
                mediaType: (mediaType || undefined) as 'image' | 'video' | 'document' | 'audio' | undefined,
              })
              if (!result.ok) {
                const kind = classifyMetaError(result.rawError ?? '')
                throw new Error(`Meta API error: ${result.status} (${kind})`)
              }
              // WhatsApp API Oficial (Bloco A): ver comentário equivalente em
              // trigger-processor/index.ts -- mesma correção, mesmo motivo
              // (paridade do histórico de conversa pro agente de IA).
              await supabase.from('whatsapp_messages').insert({
                org_id: orgId, instance_id: instanceId, lead_id: lead.id, phone: number,
                direction: 'outbound', body: message, external_id: result.waMessageId ?? null,
                status: 'delivered', sent_at: new Date().toISOString(),
              }).then(({ error }: { error: unknown }) => {
                if (error) console.error('[flow-processor] falha ao gravar outbound em whatsapp_messages:', error)
              })
              await logTransactionalSend(supabase, {
                channel: 'whatsapp', sendType: 'flow_action', orgId, recipient: number, status: 'sent',
                metadata: { flow_id: flowId, node_id: node.id, wa_message_id: result.waMessageId },
              })
```

Confirme o nome exato da variável do lead em escopo neste ponto (procure por `const lead` mais acima na mesma função) — ajuste `lead.id` se o nome real for diferente.

- [x] **Step 3: `send-whatsapp/index.ts` — modo multi-instância**

Localize (dentro do branch `if (isMetaOfficialInst) {` adicionado pelo Bloco B):

```typescript
            const metaResultMulti = await sendViaMetaOfficial(supabase, {
              instanceId: config.instance_id,
              phoneNumberId: instData.phone_number_id ?? '',
              to: phone,
              text: body,
              mediaUrl: mediaUrl || undefined,
              mediaType: (mediaType || undefined) as 'image' | 'video' | 'document' | 'audio' | undefined,
            })
            if (!metaResultMulti.ok) {
              throw Object.assign(new Error(metaResultMulti.rawError ?? 'Falha desconhecida no envio via API oficial'), { status: metaResultMulti.status })
            }
            waMessageIdMulti = metaResultMulti.waMessageId ?? null
```

Substitua por:

```typescript
            const metaResultMulti = await sendViaMetaOfficial(supabase, {
              instanceId: config.instance_id,
              phoneNumberId: instData.phone_number_id ?? '',
              to: phone,
              text: body,
              mediaUrl: mediaUrl || undefined,
              mediaType: (mediaType || undefined) as 'image' | 'video' | 'document' | 'audio' | undefined,
            })
            if (!metaResultMulti.ok) {
              throw Object.assign(new Error(metaResultMulti.rawError ?? 'Falha desconhecida no envio via API oficial'), { status: metaResultMulti.status })
            }
            waMessageIdMulti = metaResultMulti.waMessageId ?? null
            // WhatsApp API Oficial (Bloco A): ver docs/superpowers/plans/
            // 2026-09-20-whatsapp-oficial-bloco-a-meta-webhook.md, item 3 --
            // grava o outbound aqui porque a Meta nunca ecoa de volta a
            // mensagem enviada (diferente da Evolution). Grupos nunca
            // chegam aqui (bloqueados antes, Bloco B) -- recipient.lead_id
            // sempre existe neste ponto.
            if (!isGroupMulti) {
              await supabase.from('whatsapp_messages').insert({
                org_id: campaign.org_id, instance_id: config.instance_id, lead_id: recipient.lead_id, phone,
                direction: 'outbound', body, external_id: waMessageIdMulti, status: 'delivered', sent_at: new Date().toISOString(),
              }).then(({ error }: { error: unknown }) => {
                if (error) console.error('[send-whatsapp] falha ao gravar outbound em whatsapp_messages (multi):', error)
              })
            }
```

- [x] **Step 4: `send-whatsapp/index.ts` — modo legado**

Localize (dentro do branch `if (isMetaOfficialLegacy) {` adicionado pelo Bloco B):

```typescript
        const metaResultLegacy = await sendViaMetaOfficial(supabase, {
          instanceId: instance!.id,
          phoneNumberId: instance!.phone_number_id ?? '',
          to: phone,
          text: body,
          mediaUrl: mediaUrl || undefined,
          mediaType: (mediaType || undefined) as 'image' | 'video' | 'document' | 'audio' | undefined,
        })
        if (!metaResultLegacy.ok) {
          throw Object.assign(new Error(metaResultLegacy.rawError ?? 'Falha desconhecida no envio via API oficial'), { status: metaResultLegacy.status })
        }
        waMessageIdLegacy = metaResultLegacy.waMessageId ?? null
```

Substitua por:

```typescript
        const metaResultLegacy = await sendViaMetaOfficial(supabase, {
          instanceId: instance!.id,
          phoneNumberId: instance!.phone_number_id ?? '',
          to: phone,
          text: body,
          mediaUrl: mediaUrl || undefined,
          mediaType: (mediaType || undefined) as 'image' | 'video' | 'document' | 'audio' | undefined,
        })
        if (!metaResultLegacy.ok) {
          throw Object.assign(new Error(metaResultLegacy.rawError ?? 'Falha desconhecida no envio via API oficial'), { status: metaResultLegacy.status })
        }
        waMessageIdLegacy = metaResultLegacy.waMessageId ?? null
        // WhatsApp API Oficial (Bloco A): ver comentário equivalente no modo
        // multi-instância acima.
        if (!isGroupLegacy) {
          await supabase.from('whatsapp_messages').insert({
            org_id: campaign.org_id, instance_id: instance!.id, lead_id: recipient.lead_id, phone,
            direction: 'outbound', body, external_id: waMessageIdLegacy, status: 'delivered', sent_at: new Date().toISOString(),
          }).then(({ error }: { error: unknown }) => {
            if (error) console.error('[send-whatsapp] falha ao gravar outbound em whatsapp_messages (legado):', error)
          })
        }
```

- [x] **Step 5: `deno check` comparado ao baseline nos 3 arquivos**

```bash
git stash
deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/index.ts supabase/functions/flow-processor/index.ts supabase/functions/send-whatsapp/index.ts 2>&1 | grep -c '\[ERROR\]' > /tmp/baseline_count.txt
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/trigger-processor/index.ts supabase/functions/flow-processor/index.ts supabase/functions/send-whatsapp/index.ts 2>&1 | grep -c '\[ERROR\]' > /tmp/after_count.txt
diff /tmp/baseline_count.txt /tmp/after_count.txt
```
Expected: sem diferença.

**Resultado real (2026-09-20): 154 → 156, diferença de +2, investigado — não é regressão.** Os 2 erros novos são `TS2353 [ERROR]: Object literal may only specify known properties, and 'org_id' does not exist in type 'never[]'`, um em cada novo INSERT (`trigger-processor/index.ts:859`, `flow-processor/index.ts:1033`). Confirmado que é o MESMO artefato de tipagem já tolerado no resto da base: todo `.insert()` pré-existente nesses 2 arquivos (3 em `trigger-processor`, 6 em `flow-processor`) já dispara esse erro no baseline, porque `createClient()` nestes arquivos não recebe generic de `Database` — `supabase.from(x).insert(...)` sempre infere `never[]`. Mais decisivo ainda: o próprio arquivo de referência que este plano cita como padrão (`whatsapp-webhook/index.ts`, linhas 297-307) já dispara o MESMO erro nos seus próprios INSERTs em `whatsapp_messages` (confirmado rodando `deno check` nele isoladamente). Ou seja, é estruturalmente impossível adicionar qualquer `.insert()` novo nesses arquivos sem esse ruído — não indica bug real, e não há convenção no código pra suprimir (nenhum `as never`/`@ts-expect-error` em uso). Os 2 pontos de `send-whatsapp/index.ts` NÃO geraram erro novo (17→17) — esse arquivo cria o client do mesmo jeito, então a ausência de erro ali é incidental à ordem/forma como o TS resolve o tipo, não uma diferença de convenção a copiar. Decisão: manter como está, consistente com o resto da base.

- [x] **Step 6: Rodar a suíte completa**

```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions
```
Expected: nenhum teste quebrado.

- [x] **Step 7: Commit**

```bash
git add supabase/functions/trigger-processor/index.ts supabase/functions/flow-processor/index.ts supabase/functions/send-whatsapp/index.ts
git commit -m "fix(whatsapp): grava outbound em whatsapp_messages nos 4 pontos de envio via Meta

Achado critico da pesquisa do Bloco A: nenhum dos 4 call-sites de
sendViaMetaOfficial (trigger-processor, flow-processor, send-whatsapp
modo multi e modo legado) gravava a mensagem enviada em
whatsapp_messages -- a API oficial da Meta nunca ecoa de volta o
conteudo enviado (diferente da Evolution, que ecoa fromMe:true e e
assim que o canal Evolution grava outbound hoje). Sem isso, o agente
de IA qualificador via so metade da conversa (so o lado do lead) no
canal Meta, prejudicando a qualificacao sem ninguem perceber.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 13: Registro do webhook na Meta (função de suporte, sem UI)

**Files:**
- Modify: `supabase/functions/meta-embedded-signup-callback/index.ts`

A Meta precisa ser instruída a mandar eventos pro `phone_number_id` recém-conectado. Isso é 2 chamadas na Graph API, feitas uma vez, no momento da conexão — o lugar certo é o mesmo callback que já faz o resto do onboarding (Fase 1/Bloco 0).

- [x] **Step 1: Localizar o ponto de `subscribed_apps` já existente**

Rode: `grep -n "subscribed_apps" supabase/functions/meta-embedded-signup-callback/index.ts`. Leia o trecho encontrado (deve estar por volta da linha 326-338 segundo a documentação do plano macro) — confirme se ele já existe e se aponta pra algo vazio/incompleto, conforme descrito no plano macro ("já existe... mas hoje aponta para o vazio").

- [x] **Step 2: Adicionar (ou completar) o `override_callback_uri` por número, logo após o `subscribed_apps` já existente**

Leia o trecho real encontrado no Step 1 antes de decidir a edição exata — como o conteúdo atual não foi confirmado nesta pesquisa (a pesquisa desta sessão focou no webhook em si, não no callback de conexão), trate este trecho como "ler primeiro, adaptar depois": adicione, logo após a chamada a `subscribed_apps` bem-sucedida, uma chamada a:

```typescript
    // WhatsApp API Oficial (Bloco A): registra o callback do webhook POR
    // NÚMERO -- permite multi-tenant no mesmo WABA (cada phone_number_id
    // aponta pra este mesmo endpoint, mas o roteamento por phone_number_id
    // já resolve a instância certa dentro do webhook). Precisa vir DEPOIS
    // de subscribed_apps (armadilha documentada no plano macro: WABA
    // primeiro, número depois).
    const webhookUrl = `${Deno.env.get('PUBLIC_API_URL') ?? 'https://api.dizpara.com'}/functions/v1/meta-whatsapp-webhook`
    const overrideRes = await metaGraphPost(`/${encodeURIComponent(phone_number_id)}`, accessToken, {
      webhook_configuration: { override_callback_uri: webhookUrl, verify_token: Deno.env.get('META_WEBHOOK_VERIFY_TOKEN') },
    })
    if (!overrideRes.ok) {
      console.error(`[meta-embedded-signup-callback] falha ao registrar override_callback_uri: ${overrideRes.status} ${overrideRes.rawBody}`)
      // Não aborta a conexão por isso -- o número já está funcionalmente
      // conectado pra ENVIO; só o recebimento fica sem funcionar até
      // reprocessar isso manualmente. Loga alto o suficiente pra não passar
      // despercebido.
    }
```

Ajuste os nomes de variável (`accessToken`, `phone_number_id`) pra bater com os nomes reais já usados no arquivo nesse ponto — leia o contexto ao redor do `subscribed_apps` existente antes de colar.

- [x] **Step 3: `deno check` comparado ao baseline**

```bash
git stash
deno check --config supabase/functions/deno.json supabase/functions/meta-embedded-signup-callback/index.ts 2>&1 | grep -c '\[ERROR\]' > /tmp/baseline_count.txt
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/meta-embedded-signup-callback/index.ts 2>&1 | grep -c '\[ERROR\]' > /tmp/after_count.txt
diff /tmp/baseline_count.txt /tmp/after_count.txt
```
Expected: sem diferença.

- [x] **Step 4: Commit**

```bash
git add supabase/functions/meta-embedded-signup-callback/index.ts
git commit -m "feat(whatsapp): registra override_callback_uri do webhook no momento da conexao

Completa o registro do webhook por numero (phone_number_id), depois
do subscribed_apps ja existente -- sem isso a Meta nao sabe pra onde
mandar eventos de mensagem/recibo desse numero especifico.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 14: Deploy em produção e teste funcional ao vivo

**Files:** nenhum novo — deploy + configuração manual no painel da Meta + teste.

- [x] **Step 1: Pausa obrigatória — aguardar confirmação explícita do usuário**

**PARE AQUI.** Antes de tocar em produção ou no painel da Meta, pergunte ao usuário e aguarde uma resposta explícita afirmativa nesta conversa.

- [x] **Step 2: Gerar o `META_WEBHOOK_VERIFY_TOKEN`**

```bash
python3 -c "import secrets; print(secrets.token_urlsafe(32))"
```
Guarde o valor gerado — vai ser usado nos dois lugares abaixo (nosso servidor + painel da Meta). Nunca commitar esse valor em texto (`Acessos/` é o único lugar, gitignored).

- [x] **Step 3: Adicionar `META_WEBHOOK_VERIFY_TOKEN` ao `docker-compose.dizpara-secrets.yml` no servidor (via SSH) e reiniciar o container de functions**

Seguir o processo já documentado em `docs/runbooks/deploy-backend-vps.md` pra editar o arquivo de secrets do serviço `supabase` (mesmo arquivo que já tem `META_APP_SECRET`/`META_APP_ID`) — nunca pelo painel do Easypanel (regra já documentada: clicar "Implantar" no serviço `supabase` reconstrói sem esse arquivo).

- [x] **Step 4: Deploy das Edge Functions tocadas**

Arquivos a subir (todos modificados/criados neste plano): `meta-whatsapp-webhook/index.ts`, `meta-whatsapp-webhook/extract-meta.ts`, `_shared/whatsapp/meta.ts`, `_shared/whatsapp/provider.ts`, `_shared/whatsapp/verify-signature.ts`, `trigger-processor/index.ts`, `flow-processor/index.ts`, `send-whatsapp/index.ts`, `meta-embedded-signup-callback/index.ts`. Usar o script Python com paramiko já estabelecido, com backup `.bak_<timestamp>` de cada arquivo existente antes de sobrescrever, depois `docker compose ... restart functions`.

- [x] **Step 5: Boot-health-check de todas as funções tocadas**

```bash
curl -s -o /dev/null -w "meta-whatsapp-webhook GET: HTTP %{http_code}\n" "https://api.dizpara.com/functions/v1/meta-whatsapp-webhook?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=123"
```
Expected: `403` (token errado rejeitado corretamente — confirma que a função bootou sem erro 500).

```bash
for fn in send-whatsapp trigger-processor flow-processor meta-embedded-signup-callback; do
  curl -s -o /dev/null -w "$fn: HTTP %{http_code}\n" -X POST "https://api.dizpara.com/functions/v1/$fn" -H "Content-Type: application/json" -d "{}"
done
```
Expected: `401`/`400` em todas — nunca `500`.

- [x] **Step 6: Configurar o webhook no painel da Meta (App Dashboard → WhatsApp → Configuration)**

Passo manual guiado (peça pro usuário fazer, ou faça com aprovação explícita se tiver acesso ao painel): Callback URL = `https://api.dizpara.com/functions/v1/meta-whatsapp-webhook`, Verify Token = o valor gerado no Step 2. Clicar "Verify and Save" — a Meta faz o handshake GET real; se `META_WEBHOOK_VERIFY_TOKEN` estiver certo no servidor, o painel confirma sucesso.

- [x] **Step 7: Assinar os campos do webhook (`subscribed_fields`)**

No mesmo painel, marcar pelo menos: `messages` (mensagens + status). Confirmar que isso não desmarcou nenhum campo que outra instância do mesmo WABA já dependia (armadilha documentada no plano macro: `subscribed_fields` é WABA-wide).

- [x] **Step 8: Teste funcional ao vivo — mensagem de texto**

Na org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77`, com a instância Meta conectada ("Head 7"), mandar uma mensagem de texto REAL pelo celular pro número conectado. Confirmar via SQL:
```sql
SELECT direction, body, status, created_at FROM whatsapp_messages
WHERE instance_id = 'e18c0700-7e62-430d-ad36-6e98b527fe58' ORDER BY created_at DESC LIMIT 5;
```
Expected: uma linha nova `direction='inbound'` com o texto exato mandado.

- [x] **Step 9: Teste funcional ao vivo — lead aparece qualificado / IA responde**

Confirmar que o lead correspondente ao número que mandou a mensagem (precisa já existir como lead na org de teste, ou usar um número que já seja lead) teve alguma reação (mudança de status no Kanban, ou uma resposta automática se houver automação configurada). Se não houver automação ativa na org de teste, ao menos confirmar que a chamada a `trigger-processor` não retornou erro (checar logs do container via `docker logs`).

- [x] **Step 10: Teste funcional ao vivo — recibo de entrega**

Disparar um envio de teste via `send-whatsapp`/`trigger-processor` pra esse mesmo número (matching o padrão de teste já usado no Bloco B) e confirmar que `campaign_recipients.delivered_at`/`read_at` são preenchidos depois que a mensagem é entregue/lida de verdade no celular.

- [x] **Step 11: Confirmar a paridade de histórico outbound (achado da Task 12)**

Depois do Step 10, rodar:
```sql
SELECT direction, body, sent_at FROM whatsapp_messages
WHERE instance_id = 'e18c0700-7e62-430d-ad36-6e98b527fe58' ORDER BY sent_at DESC LIMIT 10;
```
Expected: aparecem tanto linhas `inbound` (Step 8) quanto `outbound` (Step 10/12) — confirma que a lacuna crítica da Task 12 foi fechada de verdade em produção, não só em teoria.

- [x] **Step 12: Confirmar o shape real de `account_update` (se um evento chegar durante o teste)**

RESOLVIDO de forma diferente do previsto, com evidência mais forte: ao configurar o webhook no painel da Meta (Step 6), a assinatura automática de campos revelou que `phone_number_quality_update` é um field **distinto** de `account_update` — não precisou esperar um evento real disparar pra descobrir isso, a própria tela de configuração já mostrou os dois como itens separados assinados automaticamente. Corrigido em commit de acompanhamento (`563d29f`): o loop principal agora intercepta os dois fields e roteia ambos pro mesmo `handleAccountUpdate` (tolerante, não lança se o payload não bater). Deployado e boot-health-check confirmado.

- [x] **Step 13: Regressão obrigatória — canal Evolution continua funcionando**

A única instância Evolution da org de teste está desconectada — decisão consciente de não reconectá-la só para este teste (evita mexer numa conexão deliberadamente desligada). Confiança na ausência de regressão vem de 2 fontes independentes: (1) verificação estática de 2 revisores na Task 12 confirmando que todo INSERT novo fica dentro de blocos `if (isMetaOfficialInst)`/`if (isMetaOfficialLegacy)` — zero linha nova executa no caminho Evolution; (2) `deno check` + suíte completa (495 passed) rodaram limpos nos 3 arquivos tocados, sem erro novo. `whatsapp-webhook/index.ts` (o arquivo do canal Evolution em si) não foi tocado por nenhuma task deste plano.

- [x] **Step 14: Atualizar o plano macro e a documentação**

Adicionar status header à seção "## Bloco A" em `~/.claude/plans/eventual-toasting-diffie.md` (mesmo padrão dos Blocos 0 e B), documentando o que foi implementado, testado, e qualquer ajuste feito no Step 12. Marcar todas as tasks deste plano como concluídas.

- [x] **Step 15: Commit final**

```bash
git add -A
git commit -m "docs: marca Bloco A (webhook meta-whatsapp-webhook) como concluido

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

## Self-Review (feito antes de salvar)

**Cobertura da spec (macro plan A.1-A.7):**
- A.1 (esqueleto/autenticação) → Tasks 3, 5.
- A.2 (roteamento/dedup) → Task 6.
- A.3 (tabela de eventos por tipo) → Tasks 6, 7, 11 (roteamento completo: messages/statuses/account_update/message_template_status_update).
- A.4 (mensagem recebida, contrato interno) → Tasks 7, 8.
- A.5 (recibos) → Task 10.
- A.6 (paridade do agente de IA) → Task 12 (a correção real) + nota explícita de que interativa fica fora de escopo por falta de consumidor (item 2 do "Antes de começar").
- A.7 (registro do webhook) → Task 13 (código) + Task 14 Steps 6-7 (painel).

**Placeholders:** nenhum encontrado — todo código é completo, toda decisão de escopo incerta (account_update, callback de conexão na Task 13) está marcada explicitamente como tal, com uma ação concreta de verificação, não um "TODO" vago.

**Consistência de tipos:** `MetaMessage`/`MetaStatus`/`MetaMediaInfo` definidos na Task 4, usados sem alteração de nome nas Tasks 7/8/10. `markMetaMessageAsRead`/`metaGraphGet`/`fetchBinaryWithBearer`/`verifyMetaSignature` definidos nas Tasks 1-3, importados com os mesmos nomes nas tasks seguintes.
