# WhatsApp — normalização de telefone, fallback de 8º/9º dígito e bloqueio de instância duplicada entre provedores

## Contexto

Durante o teste funcional da Fase 2 da API oficial do WhatsApp (Meta Cloud API), dois problemas reais de formatação de telefone apareceram, e o usuário pediu que fossem resolvidos de forma completa — junto com uma proteção nova: impedir que o mesmo número de telefone seja conectado simultaneamente como instância Evolution (WhatsApp Web/Baileys) e como instância `meta_official` (API oficial da Meta) na plataforma.

Este documento cobre 4 frentes, todas descobertas ou desenhadas na mesma sessão de brainstorming:

1. **DDI ausente em automações/flows** — bug real, confirmado.
2. **Ambiguidade do 8º/9º dígito de celular brasileiro** — fallback automático no envio via Evolution.
3. **Concorrência entre os dois provedores** — já é segura; só documentação.
4. **Bloqueio de mesmo número em dois provedores** — estende um mecanismo já existente que hoje só cobre Evolution-vs-Evolution.

Repositório: `c:\Users\santo\Documents\Github\diz-para`. SaaS B2B self-hosted, já em produção real (`https://dizpara.com`).

---

## Ponto 1 — Normalização de DDI ausente em `trigger-processor`/`flow-processor`

### O bug

`_shared/phone-normalize.ts` já existe e já resolve corretamente o DDI ausente (inclusive o caso de DDD 55 coincidir com o prefixo do Brasil — ver comentário no topo do arquivo). É usado em `send-whatsapp/index.ts` (2 pontos: linha ~1370 e ~2249), mas **não** em `trigger-processor/index.ts` nem `flow-processor/index.ts`, que ainda fazem `lead.phone!.replace(/\D/g, '')` cru, sem adicionar `55` quando ausente.

Isso foi a causa raiz confirmada do falso-negativo `"exists":false` visto ao testar via `trigger-processor` diretamente: o lead tinha telefone `81987348633` (sem DDI), e o código mandou esses mesmos dígitos pra Evolution sem normalizar. A campanha real (via `send-whatsapp`) funcionou porque aquele caminho já normaliza.

### Pontos de edição

**`supabase/functions/trigger-processor/index.ts`** — adicionar import:
```ts
import { normalizeBrazilianPhone } from '../_shared/phone-normalize.ts'
```

Branch `meta_official` (linha 822, dentro de `actionSendWhatsApp`):
```ts
// ANTES
const number = lead.phone!.replace(/\D/g, '')

// DEPOIS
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

Branch Evolution (linha 866, dentro do `else` que hoje é `number = lead.phone!.replace(/\D/g, '')`):
```ts
// ANTES
} else {
  number = lead.phone!.replace(/\D/g, '')
}

// DEPOIS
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

**`supabase/functions/flow-processor/index.ts`** — adicionar o mesmo import.

Branch `meta_official` (linha 997):
```ts
// ANTES
const number = lead.phone!.replace(/\D/g, '')

// DEPOIS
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
(o `throw` acontece ANTES do `try` de `sendViaMetaOfficial` — de propósito, pra não disparar um SEGUNDO `logTransactionalSend` quando o catch de dentro do try também tentar logar; aqui a checagem já loga e lança direto.)

Branch Evolution (linha 1047):
```ts
// ANTES
} else {
  number = lead.phone!.replace(/\D/g, '')
}

// DEPOIS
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

**Fora de escopo neste ponto**: o caminho de grupo (`groupJid`, JID de grupo — não é telefone) fica intocado nos dois arquivos. A heurística de dedup em `trigger-processor/index.ts:1357` (`phoneSuffix`, últimos 8 dígitos pra achar mensagens já trocadas) também fica intocada — já é deliberadamente tolerante a DDI ausente/presente, não precisa do fix.

---

## Ponto 2 — Fallback do 8º/9º dígito no envio via Evolution

### O problema

Alguns números de celular brasileiros cadastrados no WhatsApp antes da Anatel acrescentar o 9º dígito (2012) só resolvem pelo JID de 8 dígitos (`55DD` + 8 dígitos), mesmo o número "oficial" hoje ter 9 (`55DD9` + 8 dígitos). Não dá pra saber de antemão quais contas têm essa particularidade — só a própria Evolution/Baileys sabe, e ela avisa de forma inconfundível: quando o número não resolve, a resposta de erro contém `"exists":false` no corpo, já classificado hoje como `error_kind: 'invalid_number'` em `_shared/send-errors.ts:75-80`, e esse kind já está em `PERMANENT_ERRORS` (`_shared/retry-policy.ts:3`) — não gera retry-loop.

A API oficial da Meta **não** tem essa ambiguidade — ela resolve o número no próprio backend da Meta, que já lida com o caso dos dois formatos brasileiros de forma transparente (documentado pela própria Meta). O fallback abaixo só se aplica ao provedor Evolution.

### Arquivos novos

**`supabase/functions/_shared/whatsapp/evolution-digit-fallback.ts`**:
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

**`supabase/functions/_shared/whatsapp/evolution-send-with-fallback.ts`**:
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

### Pontos de integração (8 call sites, todos branch Evolution — nunca `meta_official`)

Em cada um, o padrão de edição é o mesmo: trocar `const res = await fetch(url, opts)` por `const { res, number: finalNumber } = await sendEvolutionWithDigitFallback(number, (n) => fetch(url, { ...opts, body: JSON.stringify({ ...JSON.parse(opts.body), number: n }) }))`, e usar `finalNumber` (não `number`) em qualquer log/persistência subsequente (`campaign_recipients`, `transactional_send_log`), pra registrar o número que **realmente** funcionou.

1. **`trigger-processor/index.ts`** — 2 pontos, dentro de `actionSendWhatsApp` (branch Evolution): o fetch de `/message/sendMedia/` (linha 908) e o de `/message/sendText/` (linha 915), ambos usando a variável `number` já resolvida no Ponto 1. Wrap com o novo helper; `logTransactionalSend` (linhas 933-951) passa a usar o número final.

2. **`flow-processor/index.ts`** — 2 pontos, dentro do `else` (branch Evolution) do node de ação WhatsApp: o `fetch(.../message/sendMedia/...)` e o `fetch(.../message/sendText/...)` (em torno das linhas 1074+ e a continuação do mesmo bloco). Mesma troca.

3. **`send-whatsapp/index.ts`** — 4 pontos:
   - Linha 1484-1490 (split multi-instância, mídia).
   - Linha 1529-1539 (split multi-instância, texto).
   - Linha ~2364 (instância única, mídia — mesmo padrão do bloco acima, número da variável `phone` já normalizada pelo Ponto 1 existente).
   - Linha ~2414 (instância única, texto).

   Em todos os 4, a variável usada no payload hoje é `phone` (não `number` — nome já estabelecido neste arquivo); o wrap segue o mesmo padrão, só trocando o nome da variável.

### Fora de escopo (documentado, não implementado agora)

O envio de **mensagens interativas** (botões/lista/enquete/carrossel) via `_shared/whatsapp-deliver.ts` (`deliverInteractive`, usado só por `send-whatsapp`) **não** recebe o fallback de dígito nesta rodada — esse módulo já tem uma lógica própria de degradação (interativa → texto equivalente em erro 4xx) que interagiria de forma não-óbvia com um segundo fallback por cima (qual tentar primeiro? degradar pra texto com o número errado, ou tentar o número certo primeiro?). Fica registrado aqui como gap conhecido: se aparecer um caso real de mensagem interativa falhando por `invalid_number` num número com a ambiguidade do 9º dígito, resolver então, com mais contexto sobre qual ordem faz mais sentido. A maioria dos envios (texto/mídia simples) já fica coberta.

---

## Ponto 3 — Concorrência entre Evolution e Meta

Nenhuma mudança de código. Confirmado ao vivo nesta sessão:

- A cota compartilhada de campanhas WhatsApp por org (`organizations.whatsapp_campaigns_used`, debitada por `try_count_whatsapp_campaign_dispatch`) já usa `FOR UPDATE OF c, o` (lock de linha da campanha E da organização) — serializa débitos concorrentes independentemente do provedor. Confirmado lendo `pg_get_functiondef` ao vivo no banco de produção.
- Cada instância (Evolution ou Meta) aponta pra um host HTTP completamente diferente (Evolution self-hosted vs `graph.facebook.com`) — não existe lock, rate-limit ou estado compartilhado entre as duas chamadas de rede.
- O guard anti-ban (`_shared/whatsapp-send-guard.ts`) já tem bypass explícito pra `provider === 'meta_official'`, verificado e testado na Fase 2.

**Ação**: adicionar um parágrafo em `docs/ARQUITETURA.md` (seção dos motores de disparo) documentando essa confirmação, pra não precisar ser re-provada numa auditoria futura — e reforçando que qualquer contador novo por org compartilhado entre provedores deve seguir o mesmo padrão `FOR UPDATE` (já é uma armadilha documentada no CLAUDE.md; este parágrafo só cross-referencia especificamente o caso dual-provider).

---

## Ponto 4 — Bloqueio de mesmo número conectado nos dois provedores

### Descoberta importante: já existe um mecanismo pra isso — só não cobre Meta

`_shared/wa-duplicate-phone.ts` (`blockIfDuplicatePhone`) já impede que o **mesmo número Evolution** fique `'connected'` em duas instâncias ao mesmo tempo — **globalmente**, entre organizações diferentes inclusive (decisão deliberada de 2026-07-30, comentário no topo do arquivo: "nem na mesma org, nem em orgs diferentes"). Já está corretamente integrado em 2 dos 3 pontos que marcam uma instância como `'connected'`:

- `manage-whatsapp-instance/index.ts` (ação `connectionState`) — usa a função compartilhada.
- `whatsapp-webhook/index.ts` (evento `CONNECTION_UPDATE`, o caminho em tempo real) — usa a função compartilhada.
- `check-whatsapp-status/index.ts` (o polling da tela de QR) — **tem uma cópia própria, inline, da MESMA lógica** (linhas 274-306), nunca consolidada pra usar a função compartilhada.

**O gap real**: a comparação hoje é sempre `.eq('phone_number', phoneNumber)` — a coluna `phone_number` só é populada por instâncias `provider='evolution'`. Instâncias `meta_official` guardam o número em `display_phone_number` (coluna diferente, formato diferente — `"+55 81 98734-8633"` em vez de dígitos crus). Uma colisão Evolution-vs-Meta nunca é detectada hoje, porque a query nunca olha pra `display_phone_number`.

### Design

**1. Nova função de fingerprint, em `_shared/wa-duplicate-phone.ts`:**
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

**2. Estender `blockIfDuplicatePhone`** pra comparar por fingerprint (em vez de igualdade exata) contra as DUAS colunas, e aceitar um número já conhecido (evita round-trip extra quando o chamador já tem o valor em mãos):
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

  // ... resto do corpo (auto-logout na Evolution, marcar 'error', notificar)
  // fica IDÊNTICO ao que já existe hoje.
}
```
O `.select` muda de `phone_number` sozinho pra incluir `display_phone_number` também; o `.eq('phone_number', phoneNumber)` vira uma busca em JS por fingerprint (a tabela é pequena — algumas centenas de linhas no total, não milhares — filtrar em JS depois de trazer só as linhas `status='connected'` é adequado, sem necessidade de function index).

**3. `check-whatsapp-status/index.ts`** — substituir o bloco inline (linhas 274-306) por:
```ts
import { blockIfDuplicatePhone } from '../_shared/wa-duplicate-phone.ts'
// ...
if (phone_number) {
  const dup = await blockIfDuplicatePhone(supabase, evoUrl, apiKey, {
    instanceId: instance_id, instanceName: inst.instance_name, orgId: profile.org_id,
    knownPhoneNumber: phone_number,
  })
  if (dup.isDuplicate) {
    return new Response(JSON.stringify({
      status: 'error', error: 'duplicate_phone',
      message: `O número +${dup.phoneNumber} já está conectado em outra instância. Desconecte-o primeiro ou use um número diferente.`,
    }), { status: 409, headers: { ...CORS, 'Content-Type': 'application/json' } })
  }
}
```
Elimina a 3ª cópia duplicada da mesma lógica — daqui pra frente há UMA implementação, usada nos 3 pontos.

**4. `meta-embedded-signup-callback/index.ts`** — dois ajustes:

   a) **Reordenar**: mover o bloco "Buscar dados de exibição" (hoje linhas 257-271, depois do `/register` e do subscribe de webhook) pra logo depois da troca OAuth (linha 168), **antes** da checagem de conflito de `phone_number_id` existente (linha 184-194, que define `existing`/`isReconnect`) — mas o novo pré-check do item (b) abaixo entra **depois** dessa checagem existente, não junto com o reordenamento do fetch. Ordem final: OAuth → fetch display info (novo lugar) → checagem de conflito de `phone_number_id` (posição atual, define `existing`) → **novo pré-check de duplicata entre provedores** → `/register` → subscribe webhook → salvar (reaproveitando o `displayJson` já buscado, sem repetir o fetch que hoje está nas linhas 259-271). Motivo do reordenamento: hoje só descobrimos `display_phone_number` DEPOIS de já ter registrado o número na Meta (ação irreversível) — antecipar essa busca permite checar a colisão ANTES de registrar. O pré-check precisa vir depois de `existing` estar definido porque usa `existing?.id` pra não acusar uma reconexão do PRÓPRIO instance como duplicata de si mesma.

   b) **Novo pré-check**, logo após a checagem de conflito de `phone_number_id` existente (linha 194), usando o `displayJson` já buscado no passo (a):
   ```ts
   if (displayJson.display_phone_number) {
     const targetFp = phoneFingerprint(displayJson.display_phone_number)
     if (targetFp) {
       const { data: candidates } = await supabase
         .from('whatsapp_instances')
         .select('id, instance_name, phone_number, display_phone_number')
         .eq('status', 'connected')
       const dup = (candidates ?? []).find(c =>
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
   Diferente do caminho Evolution (que descobre a colisão DEPOIS de já estar "conectado" de fato — a sessão do WhatsApp Web já existe no celular do usuário nesse ponto, por isso precisa desfazer/desconectar), aqui a checagem acontece ANTES de qualquer ação irreversível na Meta (`/register`) — só rejeita, sem precisar desfazer nada.

   `phoneFingerprint` precisa ser exportado de `_shared/wa-duplicate-phone.ts` (já é, pelo design acima) e importado aqui.

### Escopo de segurança entre orgs

A checagem continua **global** (sem filtro de `org_id`), exatamente como já era pra Evolution-vs-Evolution — é a decisão já tomada e correta (um número de telefone físico não pode estar ativo em dois produtos WhatsApp ao mesmo tempo, é uma restrição da própria Meta/WhatsApp, não uma regra de negócio por tenant). Isso significa que a mensagem de erro nunca deve revelar o nome da organização ou instância da OUTRA conta que já detém o número — hoje a mensagem já não revela isso (só diz "já está conectado em outra instância"), e o design acima preserva essa mesma discrição.

---

## Testes

- **`evolution-digit-fallback.test.ts`** — `alternateDigitCandidate`: número de 13 dígitos com 9 → candidato de 12 dígitos correto; número de 12 dígitos (sem 9) → `null`; número fora do padrão (comprimento diferente) → `null`.
- **`evolution-send-with-fallback.test.ts`** — `sendEvolutionWithDigitFallback` com `sendFn` mockado (mesma convenção de `fetchImpl` injetável já usada em `evoFetch`/`deliverInteractive`): sucesso direto (não chama `sendFn` de novo); falha com `invalid_number` + candidato existe + retry funciona (chama `sendFn` 2x, devolve o número alternativo); falha com `invalid_number` mas retry TAMBÉM falha (devolve a resposta ORIGINAL, não a do retry); falha com outro `error_kind` (nunca tenta retry, `sendFn` chamado só 1x).
- **`wa-duplicate-phone.test.ts`** (novo, esse arquivo não tinha teste antes) — `phoneFingerprint`: mesma fingerprint pra "5581987348633" e "558187348633" (com/sem 9); mesma fingerprint pra "+55 81 98734-8633" (formatado) e "81987348633" (cru, sem DDI); fingerprints diferentes pra DDDs diferentes com os mesmos 8 dígitos finais.
- **Dry-run funcional real** (não é teste automatizado — é o passo de aplicação em produção, na org de teste `1ebf2337-4e4e-4180-839b-3da2a7218f77`): tentar conectar uma instância Meta oficial com o MESMO número já ativo em "teste-zap" (Evolution) e confirmar o 409 amigável, sem chamar `/register` na Meta; depois, com a ordem invertida (Meta conectada primeiro, tentar parear um QR Evolution com esse número) — não totalmente reproduzível de ponta a ponta sem gastar um segundo número de teste real, então esse cenário fica validado por LEITURA CUIDADOSA do código + o teste automatizado de `phoneFingerprint`, não por execução ao vivo (documentar essa limitação na tarefa final em vez de fingir cobertura que não existe).

## Verificação

1. `pnpm build` limpo.
2. `deno check` sem erro novo (baseline via `git stash`) nos 6 arquivos tocados + 3 novos.
3. `deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions` — suíte completa, incluindo os 3 arquivos de teste novos.
4. Dry-run `BEGIN`/`ROLLBACK` não se aplica aqui — não há migration nova neste documento (o Ponto 4 é 100% aplicação-level, reaproveitando uma tabela e colunas já existentes).
5. Teste funcional ao vivo, na org de teste, cobrindo os 4 pontos: (a) disparar uma automação/flow pra um lead sem DDI e confirmar que agora funciona (Ponto 1); (b) forçar uma falha por `invalid_number` num número real de 9 dígitos legado, se um estiver disponível pra teste, e confirmar o fallback (Ponto 2) — sem um número assim disponível, documentar como não-testável ao vivo nesta rodada e confiar no teste unitário; (c) nenhuma ação — Ponto 3 é só documentação; (d) tentar conectar a Meta com o número do "teste-zap" e confirmar o bloqueio amigável (Ponto 4).

## Fora de escopo

- `send-whatsapp`'s caminho de mensagens interativas (ver nota no Ponto 2).
- Qualquer mudança em `_shared/evolution.ts`/`evoFetch` — a decisão documentada no topo desse arquivo (migração incremental, "ondas de risco crescente") continua valendo; este trabalho não tenta unificar os 21 call-sites crus de Evolution espalhados pelo projeto.
- Cache/persistência do formato de dígito que "funcionou" pra um lead (evitaria o round-trip extra em envios futuros pro mesmo contato) — otimização futura, não necessária pra correção; documentar como ideia se o volume de fallbacks acionados na prática justificar.
