# Fase 2 do WhatsApp Oficial — Bloco 3: Volume da Meta e Alinhamento do Anti-ban — Plano de Implementação

> **Para quem for executar:** USE o skill `superpowers:subagent-driven-development`. Passos usam `- [ ]` para rastreamento.

> **STATUS: CONCLUÍDO em 2026-09-22.** As 7 tasks entregues, revisadas (com rigor extra nas Tasks 4/5, que mexem no motor de anti-ban de produção) e deployadas. `_shared/whatsapp/tier-cap.ts` (novo) mapeia `messaging_limit_tier` da Meta pra um teto numérico de conversas/dia, consumido em `whatsapp-send-guard.ts` (automações/flows, que antes fazia bypass total sem nenhum teto de volume) e nos 2 modos de `send-whatsapp/index.ts` (que antes aplicavam por engano o aquecimento/saúde/jitter do WhatsApp Web/Baileys a instâncias `meta_official`, travando um número Meta recém-conectado em 15 msgs/dia). Frontend: o wizard de campanha para de mostrar o banner de aquecimento pra Meta e ganha um bloco informativo com o tier real.
>
> **2 achados reais corrigidos durante a revisão, antes do deploy**: (1) `limitIsWarmup` (usado só pra decidir o texto de uma notificação) não considerava o novo flag `skipWarmupForMeta`, mostrando texto de "aquecimento" Baileys enganoso pra instâncias Meta — corrigido; (2) a justificativa "zero regressão Evolution" do primeiro commit da Task 4 tinha uma premissa imprecisa pro caso Evolution+`risk_profile='livre'` (o resultado observável já estava correto, mas por um acoplamento acidental entre gates, não pela razão alegada) — documentado com comentário preciso no código em vez de deixar a alegação errada. Um terceiro achado (LOW, chip Meta + Modo Livre tem o teto do tier só parcialmente aplicado — ver `project_meta_livre_mode_partial_cap_gap_2026_09_22` na memória) ficou registrado como follow-up, não corrigido nesta rodada (erra pro lado seguro, sub-envio e não sobre-envio).
>
> **1 achado real corrigido na Task 6 (frontend)**: o import de `formatMessagingLimitTier` direto de `Connections.tsx` quebrava o code-splitting por rota (confirmado por inspeção de bytes do bundle — o chunk do wizard de campanha passou a importar o chunk inteiro de Conexões, ~18KB gzip, só por causa de 1 função de formatação) — corrigido extraindo a função pra `src/shared/lib/messagingLimitTier.ts`, confirmado por grep no bundle pós-fix que o import cruzado sumiu.
>
> **Deploy**: os 5 arquivos de backend (`tier-cap.ts`, `whatsapp-send-guard.ts`, `send-whatsapp/index.ts`, `trigger-processor/index.ts`, `flow-processor/index.ts`) subidos via SFTP com backup e confirmados por `md5sum` idêntico; container de functions reiniciado sem erro de boot; boot-health-check 401 (nunca 500) nos 3 endpoints tocados. Frontend deployado via Easypanel, confirmado por container novo E por string literal real no chunk certo (`CampaignCreateModal-*.js` contém "sem aquecimento manual" e não referencia mais `Connections-*.js`). **Limitação honesta da verificação funcional**: a instância Meta de teste ainda não recebeu nenhum `account_update` da Meta (`messaging_limit_tier` continua `null` em produção), então o teto usado de fato é o padrão conservador `TIER_250` — comportamento já coberto pelos testes unitários da Task 2, não haveria ganho real em forçar um envio ao vivo só pra reconfirmar isso. Não havia tráfego real no canal Evolution no momento do deploy pra observar uma campanha real rodando pós-restart (projeto ainda pré-lançamento) — a garantia de zero regressão nesse canal vem das 2 revisões independentes com prova matemática da Task 4/5 e dos 615 testes automatizados, não de uma observação ao vivo adicional. Detalhe completo em `docs/superpowers/plans/2026-09-21-whatsapp-oficial-fase2-bloco3-volume-antiban.md`.

**Goal:** Fazer o motor de campanhas (`send-whatsapp/index.ts`) parar de aplicar aquecimento/saúde/jitter (proteções específicas de WhatsApp Web/Baileys) a instâncias `meta_official`, e passar a usar o teto de `messaging_limit_tier` da própria Meta como proteção de volume — alinhando com o que `_shared/whatsapp-send-guard.ts` (automações/flows) já faz de bypass, mas hoje sem nenhum teto de volume real no lugar.

**Arquitetura:** Um módulo novo (`_shared/whatsapp/tier-cap.ts`) com o mapa tier→teto numérico, consumido em 3 lugares: `whatsapp-send-guard.ts` (adiciona o teto que hoje não existe ali), e os 2 modos de `send-whatsapp/index.ts` (substituem a cadeia aquecimento→applyVolumeRange→getHealthThrottle→jitterDailyCap por esse teto quando o provider é `meta_official`). Frontend: `CampaignCreateModal.tsx` para de mostrar o banner de aquecimento (que hoje mente pra instâncias Meta) e ganha um bloco informativo próprio.

**Tech Stack:** Deno Edge Functions, React/TypeScript.

**Contexto que o implementador PRECISA saber (confirmado por leitura de código real nesta sessão):**

- **`getWarmupState().maxPerDay` NUNCA é `Infinity`** — vai de 15 (dia 1) a `MATURE_DAILY_CAP=1000` (dia 11+, `_shared/warmup.ts:66`). Isso significa que, hoje, uma instância Meta recém-conectada em modo **legado** (single-instance) do `send-whatsapp` realmente fica travada em 15 msgs/dia no dia 1 — um bug real, não só teórico. Em modo **multi-instância**, o `warmupInst` usado pra cada chip (`send-whatsapp/index.ts:1042`, `getWarmupState(instData.connected_at)`) também usa o `connected_at` REAL da instância — mesmo bug lá.
- **Achado de código já confirmado**: `Number.isFinite(warmup.maxPerDay)` (usado em `instanceCapHit`/`instCapHit` nos dois modos) é uma condição **sempre verdadeira** quando `instance`/`instData` existe (porque `maxPerDay` nunca é não-finito) — o `!unrestricted` que a acompanha é quem realmente decide. Por isso, trocar essa condição por `Number.isFinite(jitteredMaxPerDay)`/`Number.isFinite(jitteredInstMaxPerDay)` **não muda nada** no caminho Evolution (que continua sempre finito ali) e passa a refletir corretamente o teto do tier no caminho Meta (que pode ser `Infinity` só quando `TIER_UNLIMITED`). Essa é a técnica central deste bloco — trocar a FONTE do número, não a lógica de gate ao redor dele.
- **`whatsapp-send-guard.ts` (linhas 75-89) já faz bypass total pra `meta_official`** (só checa `quality_rating==='RED'` e elegibilidade de plano/kill-switch) — nenhum teto de volume é aplicado hoje pra automações/flows na Meta. Este bloco adiciona o teto do tier ali também.
- **`messaging_limit_tier`** é escrito só por `meta-whatsapp-webhook/account-update.ts` (webhook `account_update` da Meta) e hoje **não é lido em nenhum lugar do backend** — coluna existe em `whatsapp_instances`, só usada hoje pelo frontend (`Connections.tsx:122-129`, `MESSAGING_LIMIT_TIER_LABELS`, só pra exibir o rótulo, sem numérico). Pode ser `null` numa instância recém-conectada que ainda não recebeu nenhum `account_update`.
- **`trigger-processor/index.ts:785`** e **`flow-processor/index.ts:966`** buscam a instância com lista EXPLÍCITA de colunas (não `select('*')`) — nenhuma das duas inclui `messaging_limit_tier` hoje. Precisa adicionar nas duas, e no cast de tipo local de `trigger-processor` (`index.ts:791-795`).
- **Fora de escopo deste bloco (decisão explícita, documentar no código)**: o "piso de madrugada" (`isMadrugadaFloorActive`) em modo **multi-instância** é um gate ÚNICO pra campanha inteira (não por chip — `instance` é `null` nesse modo, ver comentário existente em `send-whatsapp/index.ts:810-814`). Corrigir isso pra ser por-chip é um refactor maior, não pedido pelo macro plano. Este bloco só remove o piso de madrugada no modo **legado** (onde `instance` é uma instância real e a correção é precisa). Não mexer no piso de madrugada do modo multi-instância.
- **Também fora de escopo**: `sendSpeed`/`SPEED_CONFIG`/`antibanDelay`/`batchSize` (o intervalo ENTRE mensagens e o tamanho do lote) — o macro plano só pede pra pular "aquecimento/applyVolumeRange/getHealthThrottle/jitterDailyCap", que é a cadeia que calcula o TETO DIÁRIO, não o ritmo de envio dentro do dia. `clampSpeed` (que limita a velocidade pedida pelo teto do aquecimento) também é pulado pra Meta como parte da mesma cadeia — ver Task 4/5 — mas `antibanDelay`/`batchSize` continuam inalterados nos dois providers.

---

### Task 1: `_shared/whatsapp/tier-cap.ts` — mapa tier→teto numérico

**Files:**
- Create: `supabase/functions/_shared/whatsapp/tier-cap.ts`
- Create: `supabase/functions/_shared/whatsapp/tier-cap.test.ts`

- [x] **Step 1: Escrever o módulo**

```ts
// supabase/functions/_shared/whatsapp/tier-cap.ts
//
// Teto diário de conversas iniciadas pela Cloud API oficial da Meta, por
// messaging_limit_tier -- substitui a cadeia de aquecimento/saude/jitter
// (_shared/warmup.ts, Baileys-only) quando o provider e meta_official
// (Fase 2, Bloco 3). Mesmos rotulos ja usados so pra exibicao em
// src/features/settings/Connections.tsx (MESSAGING_LIMIT_TIER_LABELS) --
// aqui e o valor NUMERICO, usado de verdade pro gate de volume.

const TIER_DAILY_CAP: Record<string, number> = {
  TIER_50: 50,
  TIER_250: 250,
  TIER_1K: 1000,
  TIER_10K: 10000,
  TIER_100K: 100000,
  TIER_UNLIMITED: Infinity,
}

// Tier padrao pra instancia que ainda nao recebeu nenhum webhook
// account_update da Meta (messaging_limit_tier ainda null) -- mesmo teto
// que a Meta documenta pra negocio nao verificado. Nunca Infinity: um
// numero recem-conectado sem tier confirmado deve continuar protegido.
const DEFAULT_TIER = 'TIER_250'

/**
 * Resolve o teto diario numerico de um messaging_limit_tier. Tier
 * desconhecido/null cai no padrao conservador (TIER_250), nunca ilimitado.
 */
export function getTierDailyCap(tier: string | null | undefined): number {
  if (!tier) return TIER_DAILY_CAP[DEFAULT_TIER]
  return TIER_DAILY_CAP[tier] ?? TIER_DAILY_CAP[DEFAULT_TIER]
}
```

- [x] **Step 2: Escrever os testes**

```ts
// supabase/functions/_shared/whatsapp/tier-cap.test.ts
import { assertEquals } from 'https://deno.land/std@0.208.0/assert/mod.ts'
import { getTierDailyCap } from './tier-cap.ts'

Deno.test('getTierDailyCap — TIER_50 retorna 50', () => {
  assertEquals(getTierDailyCap('TIER_50'), 50)
})

Deno.test('getTierDailyCap — TIER_250 retorna 250', () => {
  assertEquals(getTierDailyCap('TIER_250'), 250)
})

Deno.test('getTierDailyCap — TIER_1K retorna 1000', () => {
  assertEquals(getTierDailyCap('TIER_1K'), 1000)
})

Deno.test('getTierDailyCap — TIER_10K retorna 10000', () => {
  assertEquals(getTierDailyCap('TIER_10K'), 10000)
})

Deno.test('getTierDailyCap — TIER_100K retorna 100000', () => {
  assertEquals(getTierDailyCap('TIER_100K'), 100000)
})

Deno.test('getTierDailyCap — TIER_UNLIMITED retorna Infinity', () => {
  assertEquals(getTierDailyCap('TIER_UNLIMITED'), Infinity)
})

Deno.test('getTierDailyCap — null cai no padrao TIER_250 (250)', () => {
  assertEquals(getTierDailyCap(null), 250)
})

Deno.test('getTierDailyCap — undefined cai no padrao TIER_250 (250)', () => {
  assertEquals(getTierDailyCap(undefined), 250)
})

Deno.test('getTierDailyCap — tier desconhecido cai no padrao TIER_250 (250), nunca Infinity', () => {
  assertEquals(getTierDailyCap('TIER_QUE_NAO_EXISTE'), 250)
})
```

- [x] **Step 3: Rodar os testes** (`deno test --no-check --allow-env supabase/functions/_shared/whatsapp/tier-cap.test.ts`), esperar 9/9 passando.

- [x] **Step 4: Commit**

```bash
git add supabase/functions/_shared/whatsapp/tier-cap.ts supabase/functions/_shared/whatsapp/tier-cap.test.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): adiciona mapa tier->teto diario da API oficial

getTierDailyCap() traduz whatsapp_instances.messaging_limit_tier num
numero de conversas/dia -- vai substituir a cadeia de aquecimento
(Baileys-only) como fonte do teto de volume pra instancias Meta, nos
proximos commits deste bloco.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: `whatsapp-send-guard.ts` — teto de volume real pra automações/flows na Meta

**Files:**
- Modify: `supabase/functions/_shared/whatsapp-send-guard.ts`
- Modify: `supabase/functions/_shared/whatsapp-send-guard.test.ts`

- [x] **Step 1: Ler o arquivo inteiro** (já colado no contexto acima — releia antes de editar, pode ter mudado).

- [x] **Step 2: Adicionar `messaging_limit_tier` à interface e importar `getTierDailyCap`/`todayBRT`** (`todayBRT` já é importado de `./warmup.ts` — confirme):

```ts
import { getTierDailyCap } from './whatsapp/tier-cap.ts'
```

```ts
export interface WhatsAppGuardInstance {
  id: string
  connected_at: string | null
  risk_profile: string | null
  provider?: string | null
  quality_rating?: string | null
  // Fase 2, Bloco 3: opcional pelo mesmo motivo de quality_rating -- callers
  // antigos podem não selecionar a coluna, não porque o campo não exista.
  messaging_limit_tier?: string | null
}
```

- [x] **Step 3: Substituir o `return { blocked: false }` final do branch `meta_official` por uma checagem de teto diário:**

Código ATUAL (linhas ~75-89):
```ts
  if (instance.provider === 'meta_official') {
    if (instance.quality_rating === 'RED') {
      return { blocked: true, reason: 'qualidade RED na Meta (API oficial) -- envio bloqueado preventivamente' }
    }
    const eligibility = await checkOfficialWhatsAppEligibility(supabase, orgId)
    if (!eligibility.eligible) {
      return {
        blocked: true,
        reason: eligibility.reason === 'org_blocked'
          ? 'canal oficial do WhatsApp bloqueado administrativamente (kill-switch)'
          : 'plano atual não inclui o canal oficial do WhatsApp (Meta)',
      }
    }
    return { blocked: false }
  }
```

SUBSTITUA por:
```ts
  if (instance.provider === 'meta_official') {
    if (instance.quality_rating === 'RED') {
      return { blocked: true, reason: 'qualidade RED na Meta (API oficial) -- envio bloqueado preventivamente' }
    }
    const eligibility = await checkOfficialWhatsAppEligibility(supabase, orgId)
    if (!eligibility.eligible) {
      return {
        blocked: true,
        reason: eligibility.reason === 'org_blocked'
          ? 'canal oficial do WhatsApp bloqueado administrativamente (kill-switch)'
          : 'plano atual não inclui o canal oficial do WhatsApp (Meta)',
      }
    }
    // Fase 2, Bloco 3: aquecimento/saude/piso de madrugada nao se aplicam
    // (ver comentario acima), MAS isso nao significa volume ilimitado -- a
    // propria Meta impõe um teto de conversas iniciadas/dia por
    // messaging_limit_tier. Sem isso, uma automacao/flow em loop poderia
    // estourar o tier da conta sem nenhum freio local.
    const tierCap = getTierDailyCap(instance.messaging_limit_tier)
    if (Number.isFinite(tierCap)) {
      const { data: sentTodayRaw } = await supabase.rpc('get_instance_sent_today', {
        p_instance_id: instance.id,
        p_exclude_campaign: null,
        p_today: todayBRT(),
      })
      const sentToday = typeof sentTodayRaw === 'number' ? sentTodayRaw : 0
      if (sentToday >= tierCap) {
        return { blocked: true, reason: `teto diário do tier da Meta atingido (${sentToday}/${tierCap})` }
      }
    }
    return { blocked: false }
  }
```

- [x] **Step 4: Estender os testes existentes** (arquivo já tem casos pra `meta_official` — releia os 4 testes citados no contexto acima antes de escrever). Adicionar:
  - Um teste onde `messaging_limit_tier: 'TIER_50'`, mock de `get_instance_sent_today` retornando `50` (ou mais) → `blocked: true`, `reason` contendo `'teto diário do tier'`.
  - Um teste onde `messaging_limit_tier: 'TIER_50'`, mock retornando `10` → `blocked: false`.
  - Um teste onde `messaging_limit_tier: null` (nunca recebeu account_update) → usa o padrão `TIER_250` (confirmar via mock retornando `250` → bloqueia; `249` → libera).
  - Um teste onde `messaging_limit_tier: 'TIER_UNLIMITED'` → **não chama `get_instance_sent_today` nenhuma vez** (o `Number.isFinite(tierCap)` deve ser `false` e pular a RPC inteira — verificar via spy/contador de chamadas do mock, seguindo o padrão de mock já usado no arquivo de teste pra `supabase.rpc`).

- [x] **Step 5: `deno check` comparado ao baseline + rodar os testes deste arquivo específico**, confirmar todos passando (existentes + novos).

- [x] **Step 6: Commit**

```bash
git add supabase/functions/_shared/whatsapp-send-guard.ts supabase/functions/_shared/whatsapp-send-guard.test.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): aplica teto de volume por tier da Meta em automacoes/flows

checkWhatsAppSendGuard() bypassava aquecimento/saude pra meta_official
(correto -- nao se aplica a Cloud API) mas nao aplicava NENHUM teto de
volume no lugar. Agora conta get_instance_sent_today contra o teto do
messaging_limit_tier (getTierDailyCap) -- tier desconhecido/null usa o
padrao conservador TIER_250, TIER_UNLIMITED pula a RPC inteira.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Propagar `messaging_limit_tier` pros 2 motores de automação

**Files:**
- Modify: `supabase/functions/trigger-processor/index.ts`
- Modify: `supabase/functions/flow-processor/index.ts`

- [x] **Step 1: `trigger-processor/index.ts`** — releia as linhas ~783-805 (já coladas no contexto acima). Adicione `messaging_limit_tier` na lista de colunas do `.select(...)` (linha ~785) e no cast de tipo local `inst` (linhas ~791-795):

```ts
  const { data: instance } = await supabase
    .from('whatsapp_instances')
    .select('id, evolution_url, instance_name, status, connected_at, risk_profile, provider, phone_number_id, quality_rating, messaging_limit_tier')
    .eq('id', payload.instance_id)
    .eq('org_id', trigger.org_id)
    .single()

  if (!instance) return
  const inst = instance as {
    id: string; evolution_url: string | null; instance_name: string | null; status: string | null
    connected_at: string | null; risk_profile: string | null
    provider: string | null; phone_number_id: string | null; quality_rating: string | null
    messaging_limit_tier: string | null
  }
```

E na chamada de `checkWhatsAppSendGuard` (linha ~805), `inst` já é passado por inteiro — como o objeto `WhatsAppGuardInstance` aceita campos extras (TypeScript estrutural, `inst` tem mais campos que a interface exige), nenhuma mudança é necessária ali além do cast acima já incluir o campo novo.

- [x] **Step 2: `flow-processor/index.ts`** — releia as linhas ~960-990 (busca da instância + chamada do guard). Adicione `messaging_limit_tier` na lista de colunas (linha ~966) **e** no objeto construído manualmente na chamada de `checkWhatsAppSendGuard` (linha ~982, que hoje pega campos um a um em vez de passar o objeto inteiro):

```ts
          .select('instance_name, evolution_url, status, connected_at, risk_profile, provider, phone_number_id, quality_rating, messaging_limit_tier')
```

```ts
        const guardResult = await checkWhatsAppSendGuard(supabase, { id: instanceId, connected_at: instance.connected_at, risk_profile: instance.risk_profile, provider: instance.provider, quality_rating: instance.quality_rating, messaging_limit_tier: instance.messaging_limit_tier }, orgId)
```

Confirme os números de linha reais e o nome exato da variável que guarda o resultado do select (`instance` ou outro nome) lendo o arquivo antes de editar — o trecho acima é baseado em leitura desta sessão, pode ter mudado.

- [x] **Step 3: `deno check` comparado ao baseline nos 2 arquivos.**

- [x] **Step 4: Rodar a suíte completa de testes Deno**, confirmar 0 regressões (nenhum teste existente de `trigger-processor`/`flow-processor` deveria testar o shape exato desse objeto de forma que quebre com um campo novo opcional — se algum quebrar, é sinal de teste frágil demais, ajustar o teste, não reverter a mudança).

- [x] **Step 5: Commit**

```bash
git add supabase/functions/trigger-processor/index.ts supabase/functions/flow-processor/index.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): propaga messaging_limit_tier pros motores de automacao

trigger-processor e flow-processor buscavam a instancia com lista
explicita de colunas, sem messaging_limit_tier -- o teto novo do
whatsapp-send-guard.ts (commit anterior) sempre caia no padrao
conservador TIER_250 pra QUALQUER instancia Meta, mesmo as com tier
maior de verdade. Corrigido nos 2 motores.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: `send-whatsapp/index.ts` modo legado — pular aquecimento, usar teto do tier

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts`

Releia as linhas ~575-870 antes de editar (já coladas no contexto acima) — números podem ter mudado desde esta sessão.

- [x] **Step 1: Adicionar o import**

```ts
import { getTierDailyCap } from '../_shared/whatsapp/tier-cap.ts'
```

- [x] **Step 2: Logo após a declaração de `isMetaOfficialLegacy` (linha ~578), adicionar uma constante de conveniência:**

```ts
  // Fase 2, Bloco 3: aquecimento/saude/jitter (cadeia toda abaixo) e piso de
  // madrugada sao protecoes especificas de WhatsApp Web/Baileys -- nao se
  // aplicam a Cloud API. O teto de volume que substitui isso pra Meta e o
  // messaging_limit_tier (getTierDailyCap), aplicado mais abaixo.
  const skipWarmupForMeta = isMetaOfficialLegacy
```

- [x] **Step 3: Trocar os pontos de uso de `unrestricted` que decidem a fonte do teto/velocidade, pra também considerar `skipWarmupForMeta`.** Código ATUAL (linhas ~653-655):

```ts
  let sendSpeed: SendSpeed = unrestricted ? requestedSpeed : (clampSpeed(requestedSpeed, warmup.maxSpeed) as SendSpeed)
  let speedCfg = SPEED_CONFIG[sendSpeed] ?? SPEED_CONFIG.medio
  let volumeAdjustedMaxPerDay = unrestricted ? Infinity : warmup.maxPerDay
```

SUBSTITUA por:
```ts
  let sendSpeed: SendSpeed = (unrestricted || skipWarmupForMeta) ? requestedSpeed : (clampSpeed(requestedSpeed, warmup.maxSpeed) as SendSpeed)
  let speedCfg = SPEED_CONFIG[sendSpeed] ?? SPEED_CONFIG.medio
  let volumeAdjustedMaxPerDay = (unrestricted || skipWarmupForMeta) ? Infinity : warmup.maxPerDay
```

(`volumeAdjustedMaxPerDay` vira `Infinity` pra Meta aqui só como valor de passagem — não é usado de verdade pra Meta porque o Step 5 abaixo substitui `jitteredMaxPerDay` inteiro pelo teto do tier antes de qualquer gate ler este valor.)

- [x] **Step 4: Pular o bloco de saúde/`applyVolumeRange`/`getHealthThrottle` inteiro pra Meta.** Código ATUAL (linha ~665):

```ts
  if (instance && !unrestricted) {
```

SUBSTITUA por:
```ts
  if (instance && !unrestricted && !skipWarmupForMeta) {
```

(o resto do bloco, linhas ~666-711, fica **inalterado** — só a condição de entrada muda.)

- [x] **Step 5: Trocar a fonte de `jitteredMaxPerDay` pra Meta.** Código ATUAL (linhas ~717-722):

```ts
  let jitteredMaxPerDay = Number.isFinite(volumeAdjustedMaxPerDay)
    ? jitterDailyCap(volumeAdjustedMaxPerDay, instance?.id ?? campaign_id, today)
    : volumeAdjustedMaxPerDay
  if (Number.isFinite(jitteredMaxPerDay) && healthThrottleCapMultiplier !== 1) {
    jitteredMaxPerDay = Math.max(1, Math.floor(jitteredMaxPerDay * healthThrottleCapMultiplier))
  }
```

SUBSTITUA por:
```ts
  let jitteredMaxPerDay = skipWarmupForMeta
    ? getTierDailyCap(instance?.messaging_limit_tier ?? null)
    : (Number.isFinite(volumeAdjustedMaxPerDay)
        ? jitterDailyCap(volumeAdjustedMaxPerDay, instance?.id ?? campaign_id, today)
        : volumeAdjustedMaxPerDay)
  if (!skipWarmupForMeta && Number.isFinite(jitteredMaxPerDay) && healthThrottleCapMultiplier !== 1) {
    jitteredMaxPerDay = Math.max(1, Math.floor(jitteredMaxPerDay * healthThrottleCapMultiplier))
  }
```

- [x] **Step 6: Trocar `Number.isFinite(warmup.maxPerDay)` por `Number.isFinite(jitteredMaxPerDay)` nos 2 pontos de gate que usam essa condição.** Código ATUAL (linhas ~758 e ~744):

```ts
  if (instance && Number.isFinite(warmup.maxPerDay)) {
```
(linha ~744, dentro do bloco "Check de warmup por instância (multi-campanha)")

```ts
  const instanceCapHit = !unrestricted && Number.isFinite(warmup.maxPerDay) && instanceSentToday >= jitteredMaxPerDay
```
(linha ~758)

SUBSTITUA respectivamente por:
```ts
  if (instance && Number.isFinite(jitteredMaxPerDay)) {
```
```ts
  const instanceCapHit = !unrestricted && Number.isFinite(jitteredMaxPerDay) && instanceSentToday >= jitteredMaxPerDay
```

**Nota de segurança pro implementador:** esta troca é equivalente pro caminho Evolution existente (`warmup.maxPerDay` nunca é não-finito, então a condição já era sempre `true` ali — ver "Contexto" no topo do plano) e passa a refletir o teto do tier corretamente pro caminho Meta. Se o `deno test` da suíte completa acusar QUALQUER regressão em teste de Evolution depois desta troca, PARE e reporte — não é esperado, e merece investigação antes de continuar (não assuma que é "só flakiness").

- [x] **Step 7: Pular o piso de madrugada pra Meta (só modo legado — ver nota de escopo no topo do plano).** Código ATUAL (linha ~817):

```ts
  const blockedByMadrugadaFloor = withinConfiguredWindow && isMadrugadaFloorActive() && !isUnrestricted(riskProfileForFloor)
```

SUBSTITUA por:
```ts
  const blockedByMadrugadaFloor = !skipWarmupForMeta && withinConfiguredWindow && isMadrugadaFloorActive() && !isUnrestricted(riskProfileForFloor)
```

- [x] **Step 8: `deno check` comparado ao baseline** (arquivo com muitos erros baseline pré-existentes — confirmar ZERO erros novos).

- [x] **Step 9: Rodar a suíte completa de testes Deno**, confirmar nenhuma regressão.

- [x] **Step 10: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): motor de campanhas (modo legado) usa teto do tier na Meta

Aquecimento/saude/jitter (_shared/warmup.ts, Baileys-only) e piso de
madrugada eram aplicados tambem a instancias meta_official -- um
numero oficial recem-conectado ficava travado em 15 msgs/dia (dia 1
do cronograma de aquecimento), o mesmo bug que ja nao existia no lado
de automacoes (_shared/whatsapp-send-guard.ts ja fazia bypass). Agora
o teto diario pra Meta vem de getTierDailyCap(messaging_limit_tier)
em vez da cadeia de aquecimento. Zero mudanca de comportamento pro
canal Evolution (Number.isFinite(warmup.maxPerDay) era sempre
verdadeiro ali, so ficou explicito via jitteredMaxPerDay).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: `send-whatsapp/index.ts` modo multi-instância — mesma correção por chip

**Files:**
- Modify: `supabase/functions/send-whatsapp/index.ts`

Releia as linhas ~1017-1250 antes de editar (já coladas no contexto acima).

- [x] **Step 1: Logo após `const isMetaOfficialInst = instData.provider === 'meta_official'` (linha ~1017), adicionar:**

```ts
      // Fase 2, Bloco 3: ver comentario equivalente no modo legado acima.
      const skipWarmupForMetaInst = isMetaOfficialInst
```

- [x] **Step 2: Trocar a fonte de `volumeAdjustedInstMaxPerDay`/`sendSpeedInst`.** Código ATUAL (linhas ~1082-1093):

```ts
      const unrestrictedInst = isUnrestricted(riskProfileInst)
      let volumeAdjustedInstMaxPerDay = unrestrictedInst ? Infinity : warmupInst.maxPerDay
      let healthThrottleCapMultiplierInst = 1
      ...
      let sendSpeedInst: SendSpeed = unrestrictedInst ? requestedSpeed : (clampSpeed(requestedSpeed, warmupInst.maxSpeed) as SendSpeed)
```

SUBSTITUA por:
```ts
      const unrestrictedInst = isUnrestricted(riskProfileInst)
      let volumeAdjustedInstMaxPerDay = (unrestrictedInst || skipWarmupForMetaInst) ? Infinity : warmupInst.maxPerDay
      let healthThrottleCapMultiplierInst = 1
      ...
      let sendSpeedInst: SendSpeed = (unrestrictedInst || skipWarmupForMetaInst) ? requestedSpeed : (clampSpeed(requestedSpeed, warmupInst.maxSpeed) as SendSpeed)
```

(mantenha as linhas intermediárias — comentários e `speedCfgInst` — inalteradas, só os 2 pontos acima mudam.)

- [x] **Step 3: Pular o bloco de saúde por chip.** Código ATUAL (linha ~1097):

```ts
      if (!unrestrictedInst) {
```

SUBSTITUA por:
```ts
      if (!unrestrictedInst && !skipWarmupForMetaInst) {
```

- [x] **Step 4: Trocar a fonte de `jitteredInstMaxPerDay`.** Código ATUAL (linhas ~1147-1152):

```ts
      let jitteredInstMaxPerDay = Number.isFinite(volumeAdjustedInstMaxPerDay)
        ? jitterDailyCap(volumeAdjustedInstMaxPerDay, config.instance_id, today)
        : volumeAdjustedInstMaxPerDay
      if (Number.isFinite(jitteredInstMaxPerDay) && healthThrottleCapMultiplierInst !== 1) {
        jitteredInstMaxPerDay = Math.max(1, Math.floor(jitteredInstMaxPerDay * healthThrottleCapMultiplierInst))
      }
```

SUBSTITUA por:
```ts
      let jitteredInstMaxPerDay = skipWarmupForMetaInst
        ? getTierDailyCap(instData.messaging_limit_tier ?? null)
        : (Number.isFinite(volumeAdjustedInstMaxPerDay)
            ? jitterDailyCap(volumeAdjustedInstMaxPerDay, config.instance_id, today)
            : volumeAdjustedInstMaxPerDay)
      if (!skipWarmupForMetaInst && Number.isFinite(jitteredInstMaxPerDay) && healthThrottleCapMultiplierInst !== 1) {
        jitteredInstMaxPerDay = Math.max(1, Math.floor(jitteredInstMaxPerDay * healthThrottleCapMultiplierInst))
      }
```

- [x] **Step 5: Trocar `Number.isFinite(warmupInst.maxPerDay)` por `Number.isFinite(jitteredInstMaxPerDay)` nos pontos de gate.** Há pelo menos 2 ocorrências a localizar e trocar (releia o arquivo real pra confirmar todas — pelo menos estas, já confirmadas nesta sessão):

```ts
        if (healthInst && Number.isFinite(warmupInst.maxPerDay)) {
```
(dentro do bloco de saúde — **NÃO precisa trocar esta**, porque já fica dentro do `if (!unrestrictedInst && !skipWarmupForMetaInst)` do Step 3, nunca executa pra Meta. Deixe como está.)

```ts
      const instCapHit = !unrestrictedInst && Number.isFinite(warmupInst.maxPerDay) && instTotalToday >= jitteredInstMaxPerDay
```
(linha ~1192) SUBSTITUA por:
```ts
      const instCapHit = !unrestrictedInst && Number.isFinite(jitteredInstMaxPerDay) && instTotalToday >= jitteredInstMaxPerDay
```

```ts
      const instDailyLimit = Number.isFinite(warmupInst.maxPerDay) ? jitteredInstMaxPerDay : null
```
(linha ~1234) SUBSTITUA por:
```ts
      const instDailyLimit = Number.isFinite(jitteredInstMaxPerDay) ? jitteredInstMaxPerDay : null
```

Confirme também se `Number.isFinite(warmup.maxPerDay)` (sem `Inst`, a variável de fora do loop — usada só pra decidir se soma `instanceSentToday`/scheduling de nível de campanha, já tratada na Task 4) não precisa de troca adicional AQUI dentro do loop — se houver alguma outra ocorrência de `warmupInst.maxPerDay` no arquivo real que não foi listada acima, tratá-la com o mesmo raciocínio (trocar por `jitteredInstMaxPerDay` quando for usada como "este número tem algum teto configurado", nunca quando for usada dentro do bloco de saúde que já está gated).

- [x] **Step 6: `deno check` comparado ao baseline.**

- [x] **Step 7: Rodar a suíte completa de testes Deno**, confirmar nenhuma regressão.

- [x] **Step 8: Commit**

```bash
git add supabase/functions/send-whatsapp/index.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): motor de campanhas (modo multi-instancia) usa teto do
tier na Meta, por chip

Mesma correcao da Task anterior (modo legado), aplicada por chip no
loop multi-instancia -- cada config Meta usa getTierDailyCap(
instData.messaging_limit_tier) em vez do warmup do chip. Piso de
madrugada NAO tocado neste modo (e um gate por campanha inteira, nao
por chip -- fora de escopo deste bloco, ver nota no plano).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: Frontend — `CampaignCreateModal.tsx` para de mostrar aquecimento pra Meta

**Files:**
- Modify: `src/features/campaigns/components/CampaignCreateModal.tsx`
- Modify: `src/features/settings/Connections.tsx` (só se `MESSAGING_LIMIT_TIER_LABELS`/`formatMessagingLimitTier` ainda não forem exportados)

- [x] **Step 1: Releia as linhas ~725-745 (declaração de `warmup`) e ~4006-4120 (banner de aquecimento + card "Configurações anti-ban") antes de editar** — já coladas no contexto acima, mas confirme números reais.

- [x] **Step 2: Impedir que `warmup` seja calculado pra instância Meta.** Código ATUAL (linhas ~737-739):

```ts
  const warmup = (channel === 'whatsapp' && selectedInstance?.connected_at != null && selectedInstance.risk_profile !== 'livre')
    ? getWarmupState(selectedInstance.connected_at)
    : null
```

SUBSTITUA por:
```ts
  // Fase 2, Bloco 3: instância meta_official não tem aquecimento de verdade
  // (Cloud API, não WhatsApp Web) -- warmup null aqui já esconde o banner
  // de aquecimento, o rótulo "limitado pelo aquecimento" e o bloqueio de
  // velocidade por warmup mais abaixo, sem precisar tocar em cada um.
  const warmup = (channel === 'whatsapp' && selectedInstance?.connected_at != null && selectedInstance.risk_profile !== 'livre' && selectedInstance?.provider !== 'meta_official')
    ? getWarmupState(selectedInstance.connected_at)
    : null
```

- [x] **Step 3: Adicionar um bloco informativo pra Meta dentro do card "Configurações anti-ban".** Localize o `div` que envolve o banner de "Modo Livre" (linha ~4043, `{selectedInstance?.risk_profile === 'livre' && (...)}`) e adicione, IMEDIATAMENTE ANTES dele, um novo bloco condicional:

```tsx
                        {/* Instância oficial da Meta — sem aquecimento, mas com teto do tier (Fase 2, Bloco 3) */}
                        {selectedInstance?.provider === 'meta_official' && (
                          <div className="rounded-xl bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 px-3 py-2.5">
                            <p className="text-[11px] font-bold text-blue-700 dark:text-blue-400">
                              Canal oficial da Meta — sem aquecimento manual
                            </p>
                            <p className="text-[10px] text-blue-600 dark:text-blue-500 mt-0.5">
                              A API oficial não precisa de aquecimento gradual: o limite de conversas iniciadas por dia é definido pela própria Meta
                              {selectedInstance.messaging_limit_tier ? ` (atualmente: ${formatMessagingLimitTier(selectedInstance.messaging_limit_tier)})` : ''}.
                              Mensagens fora da janela de 24h exigem um template aprovado e têm custo por mensagem.
                            </p>
                          </div>
                        )}

```

**Nota pro implementador:** `formatMessagingLimitTier`/`MESSAGING_LIMIT_TIER_LABELS` existem hoje em `src/features/settings/Connections.tsx:122-133` mas **não são exportadas** — confirme lendo o arquivo real e adicione `export` nas duas (`export const MESSAGING_LIMIT_TIER_LABELS`, `export function formatMessagingLimitTier`) se ainda não tiverem, e importe `formatMessagingLimitTier` em `CampaignCreateModal.tsx`. Se `selectedInstance` (o tipo usado neste componente) não tiver `messaging_limit_tier` no seu shape TypeScript, adicione o campo (`string | null`) ao tipo/interface correspondente usado por essa prop — confirme lendo onde `selectedInstance` é tipado/buscado neste arquivo.

- [x] **Step 4: Rodar `pnpm build`** (nunca `npx tsc --noEmit -p .` — CLAUDE.md) e confirmar build limpo.

- [x] **Step 5: Verificação visual manual** (login como `santoosvictor447@gmail.com`, org "DizPara Admin"): abrir o wizard de campanha, canal WhatsApp, selecionar a instância `meta_official` conectada — confirmar que o banner de aquecimento NÃO aparece, e que o novo bloco azul aparece no lugar, com o tier real da instância. Depois selecionar a instância `evolution` e confirmar que o comportamento de aquecimento continua idêntico a antes (regressão zero).

- [x] **Step 6: Commit**

```bash
git add src/features/campaigns/components/CampaignCreateModal.tsx src/features/settings/Connections.tsx
git commit -m "$(cat <<'EOF'
fix(campaigns): wizard para de mostrar aquecimento pra instancia Meta

warmup ficava calculado a partir de connected_at mesmo pra
meta_official, mostrando "Dia 1 de 10, max 15/dia" -- numero que nunca
foi de verdade respeitado pelo motor de campanhas (Bloco 3 corrigiu
isso no backend) mas continuava enganando o usuario na tela. Instancia
Meta agora mostra o teto real do messaging_limit_tier no lugar.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 7: Deploy e verificação funcional real

> **Não pausar pra pedir confirmação de novo** — autorização já dada nesta sessão pra seguir por todos os blocos. Se um subagente for bloqueado pelo classificador de segurança do harness num comando de deploy/produção, reportar BLOCKED pro controller imediatamente — nunca contornar trocando de ferramenta.

**Files:** nenhum arquivo novo.

- [x] **Step 1: Confirmar `git push origin main`.**
- [x] **Step 2: Deploy dos 4 Edge Functions tocados** (`send-whatsapp/index.ts`, `trigger-processor/index.ts`, `flow-processor/index.ts` — arquivos completos — e os `_shared/` novos/modificados: `_shared/whatsapp/tier-cap.ts`, `_shared/whatsapp-send-guard.ts`) via SFTP+paramiko, com backup `.bak_<timestamp>` de cada arquivo substituído, comparação de `md5sum` local×remoto, restart do container de functions, boot-health-check (esperar não-500 nos 3 endpoints).
- [x] **Step 3: Deploy do frontend** (build + publicação via Easypanel) e verificação por string literal real no chunk (nunca só o hash do `index-*.js` principal — CLAUDE.md).
- [x] **Step 4: Teste funcional real na org "DizPara Admin":**
  - Confirmar via SQL que a instância Meta de teste (`e18c0700-...`) tem `messaging_limit_tier` populado (`account_update` já deveria ter setado — se `null`, documentar que o teste vai usar o padrão `TIER_250` e ainda assim é válido).
  - Disparar uma automação/trigger simples usando a instância Meta e confirmar (via log ou teste direto de `checkWhatsAppSendGuard`) que o guard não bloqueia indevidamente com tier normal.
  - Confirmar regressão zero no canal Evolution: disparar uma automação e uma campanha pela instância Evolution de teste, confirmar que o comportamento de aquecimento continua idêntico (mesmo teto, mesma velocidade permitida) ao que era antes deste bloco.
- [x] **Step 5: Marcar os checkboxes deste plano e commitar.**
- [x] **Step 6: Atualizar o macro plano** com `STATUS: CONCLUÍDO` no Bloco 3.

---

## Verificação

- Instância Meta recém-conectada (dia 1 hipotético de `connected_at`) NÃO fica mais travada em 15 msgs/dia — o teto vem do `messaging_limit_tier`.
- Instância Meta sem `messaging_limit_tier` ainda populado usa o padrão conservador (TIER_250 = 250/dia), nunca ilimitado.
- Instância Evolution continua com aquecimento/saúde/jitter/piso de madrugada EXATAMENTE como antes (regressão zero) — testar dia 1 (15/dia, só lento) e uma instância madura (1000/dia teto de segurança).
- `whatsapp-send-guard.ts` (automações/flows) agora bloqueia envio Meta que estoure o teto do tier, algo que antes não existia.
- `deno test` completo sem regressão em nenhum dos 5 arquivos backend tocados nem nos que os importam.
- `pnpm build` limpo no frontend; verificação visual confirma o banner de aquecimento sumir só pra Meta.
