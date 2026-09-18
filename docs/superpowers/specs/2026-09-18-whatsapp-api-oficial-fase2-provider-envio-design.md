# WhatsApp API Oficial — Fase 2 (Camada de Provedor e Envio) — Design

## Contexto

Continuação direta da Fase 1 (`docs/superpowers/specs/2026-09-18-whatsapp-api-oficial-fase1-conexao-design.md`, migrations 515-518, em produção desde 2026-09-18). A Fase 1 entregou a conexão: `whatsapp_instances.provider` (`'evolution' | 'meta_official'`), `waba_id`/`phone_number_id`/`meta_access_token` (Vault, RPC `get_meta_token(instance_id)`, `service_role`-only)/`meta_token_expires_at`/`quality_rating`, cron diário de renovação de token.

**O que falta pra uma instância `meta_official` conectada conseguir enviar uma mensagem de verdade**: hoje NENHUM dos 3 motores de envio (`trigger-processor`, `flow-processor`, `send-whatsapp`) sabe que `provider` existe — todos os três assumem implicitamente Evolution (chamam `get_evolution_key`, montam paths `/message/sendText/{instanceName}`, classificam erro por padrão textual do Baileys). Esta fase constrói a camada que faz uma instância oficial efetivamente enviar mensagem.

## Fora de escopo (fases seguintes, não construir aqui)

- **`send-whatsapp/index.ts` (motor de Campanhas)** — fica pra uma Fase 2b separada. É o maior risco dos 3 motores: 2843 linhas, credencial só via env global (nunca por-instância), 2 caminhos de retry/circuit-breaker paralelos e divergentes (`campaign_instance_configs.consec_send_failures` vs `campaigns.consecutive_failures`). Misturar essa reforma com a dos motores irmãos multiplicaria o raio de explosão sem necessidade — `trigger-processor`+`flow-processor` já usam Vault por-instância e têm superfície pequena, exatamente o par que a regra dos "motores irmãos" do CLAUDE.md pede pra corrigir junto.
- **Templates** (criação, aprovação, mapeamento de variável posicional `{{1}}`) — Fase 4. Sem template aprovado, só é possível testar envio de texto livre dentro da janela de 24h.
- **Webhook de entrada da Meta** (`meta-whatsapp-webhook`, normalização de payload, mídia/áudio, `message_template_status_update`) — Fase 3. Sem isso, mensagens enviadas pela Fase 2 não têm confirmação de entrega/leitura persistida, e não há como saber se uma resposta chegou (janela de 24h fica sempre "fechada" na prática) — aceitável pra esta fase, que valida só o caminho de SAÍDA.
- **`messaging_limit_tier`** (coluna já existe desde a migration 515, não populada por ninguém) — reservada pra ser preenchida pelo webhook `account_update` da Fase 3, não por polling ativo. Esta fase NÃO introduz uma checagem proativa baseada nesse campo — ver seção "Guard anti-ban" abaixo pro motivo.
- **Plano/cota/billing** (Fase 5) — campanha oficial consumindo `WHATSAPP_CAMPAIGN_LIMITS` já é decisão tomada, mas só se aplica quando `send-whatsapp` (Fase 2b) existir.
- **Frontend** (Fase 6) — nenhuma tela nova. Esta fase é 100% backend.

## Levantamento de código real (não redescobrir — confirmado nesta sessão, 2026-09-18)

### `_shared/evolution.ts` (209 linhas)

`evoFetch<T>(target, path, body, opts)` (linhas 150-175) retorna `EvoResult<T>` = `{ok:true, status, data}` ou `{ok:false, status, rawError}`. Contrato inegociável (comentário linhas 16-21): em erro HTTP, `rawError` é `await res.text()` — corpo cru, verbatim, sem prefixo de status; em erro de rede/timeout, `rawError` é `err.message` e `status:0`. `_shared/send-errors.ts` classifica em cima dessa string exata.

Comentário de topo (linhas 1-21) já documenta a divergência entre os 3 motores: `send-whatsapp` resolve URL/key só via env global, `trigger-processor`/`flow-processor` resolvem por instância + Vault — "escolher uma estratégia única quebraria um dos dois grupos de campanhas em produção". Esta fase **não mexe nisso** — só adiciona um branch novo (`provider === 'meta_official'`) que convive com a divergência já existente entre os 3 motores.

Guards de SSRF existentes (não precisamos deles pra Meta — a Graph API não baixa mídia de URL arbitrária do jeito que a Evolution faz, então esses guards continuam exclusivos do caminho Evolution): `assertEvoHost` (linha 44), `isPublicHttpUrl` (linha 63), `isPublicHttpUrlResolved` (linha 93).

### `_shared/send-errors.ts` (293 linhas)

`WhatsAppErrorKind` (linhas 7-19, union de 12 valores): `invalid_number`, `invalid_format`, `instance_disconnected`, `instance_unauthorized`, `rate_limited`, `server_error`, `network`, `send_timeout`, `interactive_degraded`, `missing_phone`, `group_unavailable`, `unknown`.

`classifyWhatsAppError(rawError, status?)` (linhas 50-165) casa **padrões textuais do Baileys/Evolution** (`"connection closed"`, `"exists":false`, etc.) — a Meta Graph API retorna JSON estruturado (`{"error":{"message","type","code","error_subcode","fbtrace_id"}}`), formato completamente diferente. Sem tradutor dedicado, nenhum padrão bate e tudo cai em `unknown` (que está em `TRANSIENT_ERRORS` → retry de algo que pode ser permanente).

`ERROR_KIND_LABEL` (linhas 268-293) mapeia cada kind pra um rótulo em pt-BR exibido na UI (`AdminAudit`, telas de campanha).

### `_shared/retry-policy.ts` (64 linhas, arquivo inteiro)

```ts
const PERMANENT_ERRORS = new Set([
  'invalid_number', 'invalid_format', 'missing_phone', 'missing_email',
  'recipient_invalid', 'recipient_inexistent', 'recipient_blocked',
  'instance_unauthorized', 'auth_failure', 'lead_deleted', 'lead_discarded',
  'invalid_phone', 'group_unavailable',
])

const TRANSIENT_ERRORS = new Set([
  'server_error', 'network', 'rate_limited', 'instance_disconnected',
  'connection', 'tls_error', 'quota_exceeded', 'relay_denied', 'unknown',
])
```

`MAX_RETRIES = 3` (linha 36). `isRetryEligible(errorKind, retryCount)` = `isTransientError(errorKind) && retryCount < MAX_RETRIES` (linhas 46-48) — usado por `send-whatsapp/index.ts:1612,2464`. **`trigger-processor`/`flow-processor` NÃO usam essa função hoje** (nenhum dos dois tem retry — erro sobe via `throw` e é capturado pelo dispatcher, que só loga). Esta fase mantém esse comportamento inalterado pros 2 motores; só estende as duas listas com os kinds novos, pra quando `send-whatsapp` (Fase 2b) passar a usá-los.

### `_shared/whatsapp-send-guard.ts` (112 linhas, arquivo inteiro)

`checkWhatsAppSendGuard(supabase, instance, orgId)` (linhas 49-111): resolve `riskProfile`, aplica bypass de Modo Livre (linhas 56-57):

```ts
const unrestricted = isUnrestricted(riskProfile)
if (unrestricted) return { blocked: false }
```

— se `riskProfile === 'livre'`, retorna liberado ANTES de qualquer checagem de aquecimento/saúde. Esta fase adiciona um segundo bypass análogo, ainda mais cedo na função: `if (instance.provider === 'meta_official') return { blocked: false }`.

`messaging_limit_tier` (`whatsapp_instances`, migration 515, linha 21) confirmado: coluna existe, **sem `COMMENT ON COLUMN`**, e **nenhum código de aplicação lê ou escreve nela ainda** — nem esta função, nem `meta-embedded-signup-callback`, nem `meta-token-refresh`. É reservada pra ser populada pelo webhook `account_update` da Meta (Fase 3), não por polling ativo.

### `trigger-processor/index.ts` — `actionSendWhatsApp` (linhas 737-911)

- Payload (linhas 743-751): `instance_id`, `message`, `target?: 'lead'|'group'`, `group_jid`, `media_url`, `media_type`, `mention_all`.
- Resolve instância (linhas 779-784): `SELECT id, evolution_url, instance_name, status, connected_at, risk_profile FROM whatsapp_instances WHERE id=... AND org_id=...` — **não seleciona `provider`/`waba_id`/`phone_number_id` hoje**, precisa adicionar essas 3 colunas ao SELECT.
- Guard: `checkWhatsAppSendGuard(supabase, inst, trigger.org_id)` (linha 800).
- Credencial: `supabase.rpc('get_evolution_key', {p_instance_id: inst.id})` (linha 827) com fallback pro env (linha 837).
- Envio: fetch direto (não usa `evoFetch`) — `POST {evoUrl}/message/sendMedia/{instanceName}` (linha 866) ou `.../sendText/{instanceName}` (linha 873), `instanceName` sempre `encodeURIComponent`-eado.
- Erro: `if (!res.ok)` (linha 888) → `logTransactionalSend(status:'failed', ...)` (891-899) → `throw new Error(...)` (linha 900). **Não usa `classifyWhatsAppError` nem `isRetryEligible`** — o erro sobe pro `catch` do dispatcher (`runAction`, linhas 728-732), que só loga e retorna `false`, sem retry.
- Sucesso: `logTransactionalSend(status:'sent', ...)` (903-910).

### `flow-processor/index.ts` — branch `resource === 'whatsapp'` em `executeActionNode` (linhas 924-1059)

Estrutura espelha o trigger-processor, com 2 diferenças a preservar:
- Resolve instância (linhas 955-964) já lança (`throw new Error`) se não achar, em vez de retornar silenciosamente.
- Tem suporte a dry-run: `if (!shouldSkipRealEffect('whatsapp', !dryRun))` (linha 1005) envolve o envio real — a Fase 2 precisa preservar esse comportamento pro branch `meta_official` também (testar um Flow em modo simulação não pode disparar mensagem real por nenhum provedor).
- Envio: `.../sendMedia/{instanceName}` (linha 1026), `.../sendText/{instanceName}` (linha 1034) — aqui `instanceName` **NÃO** é `encodeURIComponent`-eado (inconsistência pré-existente com o trigger-processor, fora do escopo desta fase corrigir, mas documentada pra não copiar o padrão errado no branch novo).
- Erro: `try/catch` interno (1006-1057), `logTransactionalSend(status:'failed')` + `throw sendErr` (1056) — mesma ausência de retry do trigger-processor.

### Migrations — próximo número livre: `519`.

## Decisão-espinha: onde o `provider` entra

Nos 2 motores, o SELECT que resolve a instância passa a trazer `provider`, `waba_id`, `phone_number_id` também. Logo após resolver `status === 'connected'` e antes do guard anti-ban, um branch simples decide o caminho:

```ts
if (instance.provider === 'meta_official') {
  // ... caminho novo, delega pro _shared/whatsapp/provider.ts
} else {
  // ... caminho existente, ZERO mudança de comportamento
}
```

Nenhuma mudança de comportamento pra instâncias Evolution — o `else` é literalmente o código que já existe hoje, movido pra dentro do branch sem alteração de uma linha sequer.

## Arquivos novos: `supabase/functions/_shared/whatsapp/`

### `provider.ts`

Único ponto de entrada que os motores chamam pro caminho `meta_official`. Interface pequena, propositalmente não-genérica demais (YAGNI — só cobre o que os 2 motores precisam hoje, não uma abstração especulativa pro `send-whatsapp` da Fase 2b, que pode precisar de mais campos):

```ts
export interface MetaSendParams {
  instanceId: string
  phoneNumberId: string
  to: string // telefone E.164, sem formatação (ex.: "5581999999999")
  text?: string
  mediaUrl?: string
  mediaType?: 'image' | 'video' | 'document' | 'audio'
}

export interface MetaSendResult {
  ok: boolean
  status: number
  rawError?: string  // corpo cru do erro da Meta, mesmo contrato do evoFetch
  waMessageId?: string // wamid, pra correlacionar no webhook (Fase 3)
}

export async function sendViaMetaOfficial(
  supabase: SupabaseClientLike,
  params: MetaSendParams,
): Promise<MetaSendResult>
```

Internamente: (1) busca o token via `supabase.rpc('get_meta_token', {p_instance_id: params.instanceId})` — mesma RPC já usada por outras partes do sistema, `service_role`-only, já concedida a `service_role` desde a migration 515; (2) monta o payload no formato da Meta (`messaging_product: 'whatsapp'`, `to`, `type: 'text'|'image'|...`, corpo conforme o tipo); (3) chama `meta.ts` (abaixo) pra fazer o POST de verdade; (4) em erro, chama `meta-errors.ts` pra classificar e devolve `rawError` = string JSON crua da resposta da Meta (mesmo princípio do `evoFetch`: nunca perder informação, quem decide o que fazer com o erro é o chamador via `classifyWhatsAppError`).

Grupos: `sendViaMetaOfficial` **nem aceita** parâmetro de grupo — a checagem `target === 'group' && instance.provider === 'meta_official'` acontece ANTES de chamar essa função, direto nos 2 motores, retornando um erro claro sem nunca tentar a chamada (a Cloud API nunca teve suporte a grupo, não é uma limitação de implementação, é ausência de recurso na plataforma).

### `meta.ts`

Cliente HTTP fino pra Graph API, mesmo espírito do `evoFetch` (timeout, contrato de erro cru, sem SSRF guard — domínio é sempre `graph.facebook.com`, fixo, nunca vem de input de usuário):

```ts
const GRAPH_BASE = `https://graph.facebook.com/${Deno.env.get('META_GRAPH_VERSION') ?? 'v21.0'}`
const FETCH_TIMEOUT_MS = 15_000

export async function metaGraphPost(
  path: string,
  accessToken: string,
  body: unknown,
): Promise<{ ok: boolean; status: number; rawBody: string }> {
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

Endpoint de envio de mensagem: `POST /{phone_number_id}/messages`. Payload pra texto: `{messaging_product:'whatsapp', to, type:'text', text:{body}}`. Payload pra mídia: `{messaging_product:'whatsapp', to, type: mediaType, [mediaType]:{link: mediaUrl}}` (a Meta aceita `link` direto em vez de exigir upload prévio pra mídia pública por URL — confirmado no formato documentado na Fase 1 pra `/register`, mesmo padrão de simplicidade). Resposta de sucesso: `{messages:[{id:"wamid...."}]}` — extrair `data.messages[0].id` pro `waMessageId`.

### `meta-errors.ts`

```ts
interface MetaErrorBody {
  error?: { message?: string; type?: string; code?: number; error_subcode?: number; fbtrace_id?: string }
}

export function classifyMetaError(rawBody: string): WhatsAppErrorKind {
  let code: number | undefined
  try {
    code = (JSON.parse(rawBody) as MetaErrorBody).error?.code
  } catch {
    return 'unknown'
  }
  switch (code) {
    case 131047: return 'outside_24h_window'
    case 131026: return 'invalid_number'
    case 133010: return 'instance_disconnected'
    case 130429:
    case 131048: return 'rate_limited'
    case 190: return 'instance_unauthorized'
    case 132000:
    case 132001:
    case 132005:
    case 132012: return 'template_invalid'
    case 131042: return 'billing_not_configured'
    default: return 'unknown'
  }
}
```

Import de `WhatsAppErrorKind` de `_shared/send-errors.ts` (tipo compartilhado, nunca duplicado).

## Extensão de `_shared/send-errors.ts`

3 kinds novos no union `WhatsAppErrorKind` (linha 7-19 hoje): `outside_24h_window`, `template_invalid`, `billing_not_configured`.

`ERROR_KIND_LABEL` (linha 268-293) ganha as 3 entradas, mesmo estilo pt-BR curto das existentes:

```ts
outside_24h_window:    'Fora da janela de 24h (precisa de template)',
template_invalid:      'Template rejeitado ou inválido',
billing_not_configured: 'Pagamento não configurado na Meta',
```

## Extensão de `_shared/retry-policy.ts`

Os 3 kinds novos entram em `PERMANENT_ERRORS` (nenhum é transiente — todos exigem ação humana ou mudança de contexto que um retry automático não resolve: `outside_24h_window` precisa de template, `template_invalid` precisa de correção no template, `billing_not_configured` precisa do cliente configurar cartão na Meta). `rate_limited` e `instance_disconnected` (kinds 130429/131048/133010) **já existem** em `TRANSIENT_ERRORS`/já cobertos — nenhuma mudança necessária pra eles. `instance_unauthorized` (kind 190) **já existe** em `PERMANENT_ERRORS` — nenhuma mudança necessária.

## Guard anti-ban: bypass completo pra `meta_official`

`checkWhatsAppSendGuard` ganha um segundo bypass, ainda mais cedo que o de Modo Livre:

```ts
if (instance.provider === 'meta_official') return { blocked: false }
```

**Por que bypass total e não uma checagem baseada em `messaging_limit_tier`** (o master plan original cogitava isso): o campo não é populado por nenhum código ainda (confirmado na pesquisa) — populá-lo exigiria fazer polling ativo da Graph API ou esperar o webhook `account_update` da Fase 3, e mapear o valor de tier (`TIER_50`, `TIER_1K`, `TIER_10K`, `TIER_100K`, `TIER_UNLIMITED` — nomenclatura real da Meta) pra um limite numérico, o que é trabalho de Fase 3 (webhook) + talvez Fase 5 (billing/quota), não desta fase de envio. A proteção reativa já é suficiente pra um MVP de envio: se a Meta rejeitar por rate-limit real (código 130429/131048), a mensagem já é classificada como `rate_limited` (transiente) e cai no fluxo de retry existente — não precisamos prever o limite, só reagir bem quando ele for excedido. Documentado explicitamente aqui pra não parecer um esquecimento.

## Mudança nos motores

### `trigger-processor/index.ts`

1. SELECT da instância (linha ~779-784) ganha `provider, waba_id, phone_number_id`.
2. Logo após o guard (linha ~804), branch novo:

```ts
if (target === 'group' && inst.provider === 'meta_official') {
  await logTransactionalSend(supabase, { /* ...campos existentes... */, status: 'failed', errorMessage: 'API oficial não suporta envio para grupos' })
  throw new Error('API oficial do WhatsApp não suporta envio para grupos')
}

if (inst.provider === 'meta_official') {
  const result = await sendViaMetaOfficial(supabase, {
    instanceId: inst.id,
    phoneNumberId: inst.phone_number_id!,
    to: lead.phone!, // já validado antes (mesma checagem de target==='lead' que já existe)
    text: message,
    mediaUrl: payload.media_url,
    mediaType: payload.media_type,
  })
  if (!result.ok) {
    await logTransactionalSend(supabase, { /* ... */, status: 'failed', errorMessage: `Meta API error: ${result.status}` })
    throw new Error(`Falha ao enviar via WhatsApp Oficial: ${result.rawError}`)
  }
  await logTransactionalSend(supabase, { /* ... */, status: 'sent' })
  return
}

// ... código Evolution existente, inalterado, a partir daqui
```

(O bloco `logTransactionalSend` real usa os campos exatos já usados nas linhas 891-899/903-910 do arquivo — o snippet acima omite os campos repetidos só por brevidade; a task de implementação deve copiar a chamada real linha por linha, só trocando os valores de `status`/`errorMessage`.)

3. Retorno antecipado (`return`) depois do caminho `meta_official` evita cair no código Evolution que segue.

### `flow-processor/index.ts`

Mesma estrutura, adaptada aos nomes de variável do arquivo (`instance` em vez de `inst`, `orgId` em vez de `trigger.org_id`) e preservando o wrap de `shouldSkipRealEffect('whatsapp', !dryRun)` — o branch `meta_official` também precisa respeitar dry-run:

```ts
if (!shouldSkipRealEffect('whatsapp', !dryRun)) {
  if (instance.provider === 'meta_official') {
    // ... mesmo padrão do trigger-processor
  } else {
    // ... código Evolution existente
  }
}
```

## Segurança

- `sendViaMetaOfficial` nunca aceita `accessToken` como parâmetro externo — sempre busca via `get_meta_token(instance_id)`, RPC `service_role`-only já com `REVOKE ... FROM PUBLIC, anon, authenticated` (migration 515) — nenhuma superfície nova de exposição de token.
- `meta.ts` não tem guard de SSRF porque `GRAPH_BASE` é uma constante fixa (`graph.facebook.com`), nunca derivada de input — diferente do `evolution_url` por-instância, que É input de usuário e por isso precisa de `assertEvoHost`.
- Bloqueio de grupo pra `meta_official` acontece ANTES de qualquer chamada de rede — nunca vaza pra Meta uma tentativa de envio de grupo que ela rejeitaria de qualquer forma, e produz mensagem de erro clara em vez de um erro cru da Graph API.
- `rawError`/`rawBody` de erro da Meta pode conter `fbtrace_id` e detalhes internos — seguir o padrão já usado pro erro da Evolution: logar via `logError`/`logTransactionalSend`, nunca expor o JSON cru pro lead/destinatário (só aparece em telas administrativas, como já acontece hoje).

## Verificação

1. `pnpm build` limpo.
2. `deno check` nos 5 arquivos tocados/criados (`_shared/whatsapp/provider.ts`, `meta.ts`, `meta-errors.ts`, `trigger-processor/index.ts`, `flow-processor/index.ts`) — comparar contagem de erros contra baseline via `git stash` (nunca assumir 0 erros novos sem comparar).
3. `deno test` da suíte existente (`send-errors.test.ts`/`retry-policy.test.ts` se existirem — confirmar nomes reais antes de escrever a tarefa) continua passando com os 3 kinds novos adicionados.
4. Dry-run **não se aplica** — esta fase não tem migration (schema já está pronto desde a Fase 0). Se alguma migration 519 acabar sendo necessária durante a implementação (não previsto por este design), segue o mesmo processo de dry-run `BEGIN;`/`ROLLBACK;` das fases anteriores.
5. Teste funcional real: usando o número de teste grátis da Meta (mesmo usado na verificação da Fase 1 — `phone_number_id`/token em `Acessos/Meta.md`), inserir manualmente uma instância `meta_official` de teste na org "DizPara Admin" (mesmo padrão do teste da Fase 1) e disparar uma automação/trigger real que chame `actionSendWhatsApp` — confirmar que a mensagem chega no WhatsApp de um número destinatário verificado (a Meta exige que o destinatário esteja na lista de "números verificados" do número de teste — até 5 grátis) e que `wamid` é retornado.
6. Confirmar explicitamente que uma instância **Evolution** existente continua funcionando de forma idêntica (regressão) — disparar um envio real por trigger-processor E por flow-processor numa instância Evolution de teste, sem nenhuma mudança de comportamento perceptível.
7. Forçar cada erro novo manualmente (chamar `meta.ts` com um `to` fora da janela de 24h, com `phone_number_id` de uma instância com token revogado, etc.) e confirmar que `classifyMetaError` devolve o kind certo e que o log/mensagem de erro fica claro — não é suficiente só ler o código, o mapeamento código-Meta→kind precisa ser testado contra uma resposta real da Graph API pelo menos uma vez por categoria viável de reproduzir (janela de 24h e template são reproduzíveis sem custo; token revogado exige desconectar e tentar enviar).
