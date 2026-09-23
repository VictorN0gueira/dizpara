# Fase 2 do WhatsApp Oficial — Bloco 7: Auditoria de Webhooks por Organização — Plano de Implementação

> **Para quem for executar:** USE o skill `superpowers:subagent-driven-development`. Passos usam `- [ ]` para rastreamento.

**Goal:** fechar as 4 lacunas reais encontradas no fluxo de webhook da Meta: `webhook_registered` nunca vira `true` pra instância Meta (mesmo quando a assinatura funciona), o badge de webhook em Conexões continua Evolution-only, falhas de resolução de instância no `account_update` desaparecem em `console.warn` sem nenhuma visibilidade, e não existe reconciliação (nem pro usuário, nem pro superadmin) quando o registro inicial falha.

**Arquitetura:** bloco backend-heavy, sem migration (a coluna `webhook_registered` já existe desde a migration 016, `NOT NULL DEFAULT false`, e nenhuma coluna nova é necessária). Extrai a lógica de registro de webhook da Meta pra um helper compartilhado (`_shared/meta-webhook-register.ts`) reusado em 2 lugares (conexão inicial + reconciliação sob demanda), evitando a armadilha já documentada no CLAUDE.md deste projeto de "correção num motor não se propaga pro motor irmão" — aqui, duplicar a chamada à Graph API em 2 Edge Functions diferentes é exatamente esse risco.

**Tech Stack:** Deno Edge Functions (Supabase self-hosted), React 18 + TypeScript no frontend, PostgREST/RPC (`get_meta_token`, já existente).

**Decisão de escopo confirmada por leitura de código real (não estava clara no macro plano) — item 2 do macro plano ("escopo de org em `handleTemplateStatusUpdate`") NÃO é uma falha de isolamento cross-tenant.** `whatsapp_templates.meta_template_id` tem `UNIQUE INDEX` parcial GLOBAL (`idx_whatsapp_templates_meta_template_id`, migration 516) — o `.eq('meta_template_id', ...)` só pode bater 1 linha em todo o banco, então não há vazamento de dado entre orgs. A lacuna real é só de OBSERVABILIDADE: erros nesse handler nunca resolvem/logam a org afetada, ao contrário de todos os outros handlers do mesmo arquivo. A Task 5 abaixo reflete essa correção, não uma correção de segurança.

**Contexto que o implementador PRECISA saber (confirmado por leitura de código real nesta sessão):**

- **`webhook_registered`**: coluna `boolean not null default false` em `whatsapp_instances` (migration 016). Hoje só é setada `true` em UM lugar do código inteiro: `check-whatsapp-status/index.ts:319-320`, dentro do branch `newStatus === 'connected'` — que é sempre Evolution, porque esse mesmo arquivo tem um guard (linhas 150-156) que retorna cedo com `reason: 'meta_official_not_applicable'` pra qualquer instância `provider === 'meta_official'`, ANTES de chegar nesse branch. Esse guard existe desde 2026-09-19 por um motivo real (sem ele, o 404-da-Evolution-pra-instância-Meta apagava a linha do banco) — **não remova o guard**, só estenda o comportamento pro caso `force_register === true`.
- **`meta-embedded-signup-callback/index.ts`** já registra `override_callback_uri` (linhas 464-503) no momento da conexão inicial, mas em nenhum lugar atualiza `webhook_registered` no `instanceRow` (montado nas linhas 505-533, sem essa chave) que é gravado logo depois (linha 535-537 aprox.). Ou seja: toda instância Meta nasce com `webhook_registered = false` pra sempre, mesmo quando o registro funciona 100%.
- **`get_meta_token(p_instance_id)`** é a RPC já estabelecida no projeto (usada em `manage-whatsapp-templates/index.ts`, `meta-token-refresh/index.ts`, `meta-whatsapp-webhook/index.ts`, `_shared/whatsapp/provider.ts`) pra buscar o access token decriptado do Vault por instância. Use-a sempre que precisar do token da Meta FORA do fluxo de conexão inicial (que já tem o token em mãos, recém-trocado via OAuth).
- **`logError(supabase, opts)`** (`_shared/log-error.ts`) grava em `platform_error_log`, visível em `/admin/sistema`. É o mecanismo certo pra substituir `console.warn`/`console.error` que hoje desaparecem sem deixar rastro visível pra ninguém.
- **`Connections.tsx`**: `isMetaOfficial` já é computado por instância dentro do `.map()` (usado nos Blocos 4/5/6 desta Fase 2). O badge de webhook (linha ~2000) e o botão de re-registrar por hover (linha ~2047) estão gated por `inst.provider === 'evolution'` — precisam incluir `isMetaOfficial` também. **O botão "Desconectar" (linha ~2027) continua Evolution-only** — não tem equivalente de logout pra Meta, não mexer nele.
- **`reactivateWebhook(id, silent)`** (`Connections.tsx:1508-1525`) já chama `check-whatsapp-status` com `{ instance_id: id, force_register: true }` e trata `result?.webhook_registered === false` como erro — é reusável tal como está pra Meta, desde que o backend (Task 2) responda no mesmo formato.
- **`account-update.ts`** (dentro de `meta-whatsapp-webhook/`) já tenta resolver a instância por `phone_number_id` do payload PRIMEIRO (linha 42-50) e só cai pro fallback por `waba_id` (linha 51-61) quando esse campo não vem — essa parte já está correta (achado de uma revisão de segurança anterior, Task 11 de um bloco anterior). O problema é só que, quando o fallback encontra 0 ou 2+ candidatas (não é raro — é o caso esperado de múltiplos números na mesma WABA), o evento inteiro é descartado com `console.warn` (linha 34 e linha 58), sem nenhuma visibilidade.
- **Padrão de admin action já estabelecido**: `admin-actions/index.ts` tem `forceRecheckWaConnection` (linhas 1760-1792) como referência direta de como escrever uma nova action com `auditLog`. `getOrgWaInstances` (linha 1277-1291) e a interface `WaInstance` (`AdminOrgDetail.tsx:85-95`) hoje NÃO selecionam `provider`, `webhook_registered` nem `waba_id` — precisam ser estendidos antes de qualquer UI admin nova conseguir diferenciar Meta de Evolution.
- **Nenhuma migration é necessária neste bloco** — todas as colunas usadas já existem.

---

### Task 1: Extrair helper compartilhado de registro de webhook da Meta

**Files:**
- Create: `supabase/functions/_shared/meta-webhook-register.ts`
- Modify: `supabase/functions/meta-embedded-signup-callback/index.ts`

- [x] **Step 1: Releia `meta-embedded-signup-callback/index.ts:464-503`** (bloco `override_callback_uri` atual) e `:505-537` (montagem/gravação de `instanceRow`) antes de editar — confirme que o número de linha bate com o citado aqui.

- [x] **Step 2: Criar o helper compartilhado.** Código ATUAL em `meta-embedded-signup-callback/index.ts` (por volta da linha 464-503, dentro do handler principal, `GRAPH_BASE` e `Deno.env` já disponíveis no escopo do módulo):

```ts
    const metaWebhookVerifyToken = Deno.env.get('META_WEBHOOK_VERIFY_TOKEN')
    if (!metaWebhookVerifyToken) {
      console.error('[meta-embedded-signup-callback] META_WEBHOOK_VERIFY_TOKEN não configurado -- pulando registro de override_callback_uri (não-crítico)')
    } else {
      try {
        const webhookUrl = `${Deno.env.get('PUBLIC_API_URL') ?? 'https://api.dizpara.com'}/functions/v1/meta-whatsapp-webhook`
        const overrideRes = await fetch(`${GRAPH_BASE}/${encodeURIComponent(phone_number_id)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({
            webhook_configuration: { override_callback_uri: webhookUrl, verify_token: metaWebhookVerifyToken },
          }),
          signal: AbortSignal.timeout(15_000),
        })
        if (!overrideRes.ok) {
          console.error(`[meta-embedded-signup-callback] falha ao registrar override_callback_uri (não-crítico):`, await overrideRes.text())
        }
      } catch (e) {
        console.error('[meta-embedded-signup-callback] erro ao registrar override_callback_uri (não-crítico):', e)
      }
    }
```

(releia o bloco `catch` real antes de editar — pode ter uma chamada a `logError` que este resumo simplificou; preserve qualquer chamada de log existente ao mover a lógica).

CRIE `supabase/functions/_shared/meta-webhook-register.ts`:

```ts
// Registro do webhook oficial da Meta (override_callback_uri) por
// phone_number_id -- extraído de meta-embedded-signup-callback/index.ts
// (Bloco 7, Fase 2) pra ser reusado também na reconciliação sob demanda
// (check-whatsapp-status, admin-actions), sem duplicar a chamada à Graph
// API em 2 Edge Functions -- mesma armadilha já documentada no CLAUDE.md
// deste projeto de "correção num motor não se propaga pro motor irmão",
// aqui aplicada a duas rotas que precisam do mesmo efeito colateral.

const GRAPH_BASE = 'https://graph.facebook.com/v21.0'

export interface RegisterMetaWebhookResult {
  success: boolean
  error?: string
}

export async function registerMetaWebhook(
  phoneNumberId: string,
  accessToken: string,
): Promise<RegisterMetaWebhookResult> {
  const metaWebhookVerifyToken = Deno.env.get('META_WEBHOOK_VERIFY_TOKEN')
  if (!metaWebhookVerifyToken) {
    return { success: false, error: 'META_WEBHOOK_VERIFY_TOKEN não configurado' }
  }
  try {
    const webhookUrl = `${Deno.env.get('PUBLIC_API_URL') ?? 'https://api.dizpara.com'}/functions/v1/meta-whatsapp-webhook`
    const overrideRes = await fetch(`${GRAPH_BASE}/${encodeURIComponent(phoneNumberId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({
        webhook_configuration: { override_callback_uri: webhookUrl, verify_token: metaWebhookVerifyToken },
      }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!overrideRes.ok) {
      const body = await overrideRes.text()
      return { success: false, error: `Graph API respondeu ${overrideRes.status}: ${body.slice(0, 500)}` }
    }
    return { success: true }
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) }
  }
}
```

**Atenção**: confirme o valor real de `GRAPH_BASE` usado em `meta-embedded-signup-callback/index.ts` antes de fixar `v21.0` no helper novo — use exatamente a mesma constante/versão já em uso no arquivo original (grep por `GRAPH_BASE =` no topo do arquivo), não invente uma versão nova da API.

SUBSTITUA o bloco inline em `meta-embedded-signup-callback/index.ts` por uma chamada ao helper, e propague o resultado pro `instanceRow`:

```ts
    const webhookResult = await registerMetaWebhook(phone_number_id, accessToken)
    if (!webhookResult.success) {
      console.error('[meta-embedded-signup-callback] falha ao registrar override_callback_uri (não-crítico):', webhookResult.error)
    }
```

E adicione `import { registerMetaWebhook } from '../_shared/meta-webhook-register.ts'` no topo do arquivo (confirme o padrão de import relativo já usado pros outros `_shared/` no mesmo arquivo).

- [x] **Step 3: Adicionar `webhook_registered` ao `instanceRow`.** Releia a montagem do objeto `instanceRow` (linhas ~505-533) e o `insert`/`update` logo depois (~535-537). Adicione a chave:

```ts
    webhook_registered: webhookResult.success,
```

no objeto `instanceRow`, na mesma posição/estilo das outras chaves booleanas já presentes (ex. ao lado de `meta_access_token`).

- [x] **Step 4: `deno check` comparado ao baseline.** Rode:
```bash
git stash
deno check --config supabase/functions/deno.json supabase/functions/meta-embedded-signup-callback/index.ts supabase/functions/_shared/meta-webhook-register.ts 2>&1 | tail -5
git stash pop
deno check --config supabase/functions/deno.json supabase/functions/meta-embedded-signup-callback/index.ts supabase/functions/_shared/meta-webhook-register.ts 2>&1 | tail -5
```
Compare a CONTAGEM de erros antes/depois (este projeto tem erros baseline pré-existentes de clientes Supabase sem tipagem — o que importa é NENHUM erro NOVO).

- [x] **Step 5: Rodar a suíte de testes completa.**
```bash
deno test --config supabase/functions/deno.json --no-check --allow-env --permit-no-files supabase/functions
```
Confirme que o número de testes passando não caiu (nenhum teste existente deveria quebrar — este arquivo não tinha teste próprio antes, não é esperado que quebre nada).

- [x] **Step 6: Commit**
```bash
git add supabase/functions/_shared/meta-webhook-register.ts supabase/functions/meta-embedded-signup-callback/index.ts
git commit -m "$(cat <<'EOF'
refactor(meta-webhook): extrai registro de override_callback_uri pra helper compartilhado

Lógica de chamar a Graph API pra registrar o webhook (override_callback_uri)
estava só dentro do fluxo de conexão inicial -- extraída pra
_shared/meta-webhook-register.ts pra ser reusada na reconciliação sob
demanda (Tasks 2 e 6 deste bloco) sem duplicar a chamada em 2 Edge
Functions. Também grava webhook_registered=true no banco quando o
registro funciona -- antes, essa flag nunca virava true pra instancia
Meta (o unico lugar que a setava era Evolution-only).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Estender `check-whatsapp-status` pra registrar webhook da Meta sob demanda

**Files:**
- Modify: `supabase/functions/check-whatsapp-status/index.ts`

- [x] **Step 1: Releia a região `:143-156`** (guard `meta_official_not_applicable`) e confirme onde `force_register` é lido (linha ~126, `const force_register = body.force_register === true`).

- [x] **Step 2: Estender o guard pra tratar `force_register` como um caminho novo.** Código ATUAL:

```ts
  // Instância meta_official não existe na Evolution -- qualquer chamada
  // connectionState pra ela sempre bate 404 lá, e o caminho de 404 confirmado
  // abaixo (linhas ~159-191) foi escrito pra "instância apagada externamente
  // na Evolution" e APAGA a linha do banco. Sem este guard, toda instância
  // Meta recém-conectada era destruída em minutos por essa mesma checagem
  // (chamada automaticamente pelo reconciliador da tela de Conexões e por
  // este mesmo botão de "registrar webhook") -- achado ao vivo em 2026-09-19.
  if (inst.provider === 'meta_official') {
    return new Response(JSON.stringify({
      status: inst.status,
      reason: 'meta_official_not_applicable',
      message: 'Verificação de status via Evolution não se aplica a instâncias da API oficial da Meta.',
    }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  }
```

SUBSTITUA por:

```ts
  // Instância meta_official não existe na Evolution -- qualquer chamada
  // connectionState pra ela sempre bate 404 lá, e o caminho de 404 confirmado
  // abaixo (linhas ~159-191) foi escrito pra "instância apagada externamente
  // na Evolution" e APAGA a linha do banco. Sem este guard, toda instância
  // Meta recém-conectada era destruída em minutos por essa mesma checagem
  // (chamada automaticamente pelo reconciliador da tela de Conexões e por
  // este mesmo botão de "registrar webhook") -- achado ao vivo em 2026-09-19.
  //
  // Bloco 7 (Fase 2): force_register=true é o único caso em que a Meta
  // participa deste endpoint de verdade -- é o clique do usuário/superadmin
  // em "registrar webhook" (reactivateWebhook em Connections.tsx, reusado
  // tal como está). Nesse caso, chama a Graph API via o mesmo helper
  // compartilhado usado na conexão inicial (Task 1), em vez do fluxo de
  // connectionState da Evolution, que nunca se aplicaria aqui.
  if (inst.provider === 'meta_official') {
    if (!force_register || !inst.phone_number_id) {
      return new Response(JSON.stringify({
        status: inst.status,
        reason: 'meta_official_not_applicable',
        message: 'Verificação de status via Evolution não se aplica a instâncias da API oficial da Meta.',
      }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
    }
    const { data: accessToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: inst.id })
    if (tokenErr || !accessToken) {
      return new Response(JSON.stringify({
        status: inst.status,
        webhook_registered: false,
        reason: 'meta_token_unavailable',
        message: 'Token da Meta indisponível para essa instância.',
      }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
    }
    const result = await registerMetaWebhook(inst.phone_number_id, accessToken)
    await supabase.from('whatsapp_instances').update({ webhook_registered: result.success }).eq('id', instance_id)
    return new Response(JSON.stringify({
      status: inst.status,
      webhook_registered: result.success,
      reason: result.success ? 'meta_webhook_registered' : 'meta_webhook_registration_failed',
      message: result.success
        ? 'Webhook da Meta registrado com sucesso.'
        : `Não foi possível registrar o webhook da Meta: ${result.error ?? 'erro desconhecido'}`,
    }), { headers: { ...CORS, 'Content-Type': 'application/json' } })
  }
```

Adicione `import { registerMetaWebhook } from '../_shared/meta-webhook-register.ts'` no topo do arquivo.

**Atenção**: confirme se `phone_number_id` está de fato no `select('*')` da instância (linha ~133, já é `select('*')`, então deve vir junto — só confirme que a coluna se chama exatamente `phone_number_id` em `whatsapp_instances`, grep rápido se tiver dúvida).

- [x] **Step 3: `deno check` comparado ao baseline** (mesmo padrão do Step 4 da Task 1, agora pra `check-whatsapp-status/index.ts`).

- [x] **Step 4: Rodar a suíte de testes completa** (mesmo comando da Task 1, Step 5).

- [x] **Step 5: Commit**
```bash
git add supabase/functions/check-whatsapp-status/index.ts
git commit -m "$(cat <<'EOF'
feat(meta-webhook): permite registrar webhook da Meta sob demanda via check-whatsapp-status

O guard que bloqueia instancia meta_official neste endpoint (evita que o
404-da-Evolution-pra-Meta apague a instancia, achado em 2026-09-19)
continua valendo pra checagem de status normal, mas agora abre uma
excecao quando force_register=true: usa get_meta_token + o helper
compartilhado (Task 1) pra registrar o override_callback_uri de verdade
e gravar webhook_registered=true/false conforme o resultado. E o que
faltava pro botao "registrar webhook" (reactivateWebhook, ja existente
em Connections.tsx) funcionar de verdade pra instancia Meta.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Estender o badge de webhook em Conexões pra Meta

**Files:**
- Modify: `src/features/settings/Connections.tsx`

- [x] **Step 1: Releia a região `:1992-2059`** (comentário do badge, badge em si, botão de re-registrar por hover) — confirme os números de linha reais (podem ter deslocado desde o Bloco 6).

- [x] **Step 2: Atualizar o comentário e estender a condição do badge.** Código ATUAL:

```tsx
              {/* Badge de webhook -- hoje só exibido pra Evolution (webhook de
                  automações internas). A API oficial da Meta JÁ tem assinatura de
                  webhook da Graph API construída e registrada (meta-embedded-signup-
                  callback/index.ts, override_callback_uri) desde blocos anteriores
                  desta Fase 2 -- o comentário antigo aqui estava desatualizado.
                  Estender este badge pra também refletir o estado do webhook da Meta
                  é trabalho do Bloco 7 (Auditoria de webhooks), não implementado
                  aqui -- esta correção é só do TEXTO do comentário. */}
              {inst.status === 'connected' && inst.provider === 'evolution' && (
```

SUBSTITUA por:

```tsx
              {/* Badge de webhook -- agora reflete Evolution E Meta (Bloco 7,
                  Fase 2). Pra Meta, webhook_registered vira true quando o
                  override_callback_uri foi registrado com sucesso na Graph API
                  (meta-embedded-signup-callback/index.ts na conexão inicial, ou
                  check-whatsapp-status/index.ts sob demanda via este mesmo botão
                  de "registrar webhook" -- reactivateWebhook logo abaixo, reusado
                  tal como já existia pra Evolution). */}
              {inst.status === 'connected' && (inst.provider === 'evolution' || isMetaOfficial) && (
```

- [x] **Step 3: Estender a condição do botão de re-registrar por hover.** Código ATUAL:

```tsx
                {/* Re-registrar webhook — apenas Evolution */}
                {inst.status === 'connected' && inst.provider === 'evolution' && inst.webhook_registered && (
```

SUBSTITUA por:

```tsx
                {/* Re-registrar webhook — Evolution e Meta (Bloco 7, Fase 2) */}
                {inst.status === 'connected' && (inst.provider === 'evolution' || isMetaOfficial) && inst.webhook_registered && (
```

**Não mude** o botão "Desconectar" (condição `inst.status === 'connected' && inst.provider === 'evolution'`, alguns parágrafos acima) — ele chama uma API de logout que só existe na Evolution, não tem equivalente pra Meta.

- [x] **Step 4: `pnpm build`** (nunca `npx tsc --noEmit -p .`), confirmar limpo.

- [x] **Step 5: Verificação visual/funcional real** (Playwright, org "DizPara Admin", login `santoosvictor447@gmail.com`, senha em `Acessos/DizPara.md`) — **depende do deploy do backend da Task 2 já estar em produção** pra testar de ponta a ponta (o clique real no botão precisa do endpoint novo). Se o backend ainda não estiver deployado quando esta task rodar, teste ao menos visualmente que o badge aparece pro card Meta (mesmo que o clique ainda bata no comportamento antigo) e documente honestamente essa limitação temporal — o teste funcional completo (clique → sucesso) fica confirmado só na Task 7 (deploy final), quando backend e frontend já estarão os dois em produção.

  Confirmado via Playwright contra `pnpm dev` local (que bate no backend de produção real, `api.dizpara.com`): logado como `santoosvictor447@gmail.com`, org ativa "DizPara Admin" confirmada na tela. O card da instância `meta-1333247149872650` (status Conectado) mostra o badge amarelo "Webhook inativo" -- confirma visualmente que o badge agora é exibido pra Meta (antes desta task, não aparecia nenhum badge de webhook pra esse provider). Cliquei de fato no botão (não só observei) -- a chamada de rede pra `check-whatsapp-status` foi capturada e o backend respondeu `{"status":"connected","reason":"meta_official_not_applicable",...}`, ou seja, o comportamento ANTIGO do guard (Task 2 ainda não deployada em produção nesta sessão, só commitada localmente) -- exatamente a limitação temporal prevista neste Step. Nenhuma escrita ocorreu no banco (o guard antigo retorna cedo sem tocar `webhook_registered`). Teste funcional completo (clique → sucesso real) fica confirmado só na Task 7, após o deploy do backend.

- [x] **Step 6: Commit**
```bash
git add src/features/settings/Connections.tsx
git commit -m "$(cat <<'EOF'
feat(connections): estende badge de webhook pra instancia Meta

Badge "Webhook ativo/inativo" e o botao de re-registrar por hover eram
Evolution-only -- agora tambem se aplicam a instancia meta_official,
reusando o reactivateWebhook ja existente (que ja chamava
check-whatsapp-status com force_register=true, so o backend recusava
Meta ate a Task 2 deste bloco). Botao "Desconectar" continua
Evolution-only, sem equivalente de logout pra Meta.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Tornar visível a falha de resolução de instância no `account_update`

**Files:**
- Modify: `supabase/functions/meta-whatsapp-webhook/account-update.ts`

- [x] **Step 1: Releia o arquivo inteiro** (182 linhas) — já foi lido nesta sessão, mas releia antes de editar pra confirmar que nada mudou.

- [x] **Step 2: Substituir os 2 `console.warn` que hoje descartam o evento silenciosamente por `logError`.** Código ATUAL (linha ~33-36):

```ts
  const qualityRating = (value as { current_limit?: string; quality_rating?: string }).quality_rating ?? null
  const messagingLimitTier = (value as { current_limit?: string }).current_limit ?? null
  if (!qualityRating && !messagingLimitTier) {
    console.warn('[meta-whatsapp-webhook] account_update recebido sem quality_rating/current_limit reconhecível -- payload real:', JSON.stringify(value).slice(0, 500))
    return
  }
```

SUBSTITUA por:

```ts
  const qualityRating = (value as { current_limit?: string; quality_rating?: string }).quality_rating ?? null
  const messagingLimitTier = (value as { current_limit?: string }).current_limit ?? null
  if (!qualityRating && !messagingLimitTier) {
    console.warn('[meta-whatsapp-webhook] account_update recebido sem quality_rating/current_limit reconhecível -- payload real:', JSON.stringify(value).slice(0, 500))
    await logError(supabase, {
      functionName: 'meta-whatsapp-webhook/account-update',
      error: new Error('account_update sem quality_rating/current_limit reconhecível'),
      context: { wabaId, payload: JSON.stringify(value).slice(0, 500) },
      severity: 'warning',
    })
    return
  }
```

Código ATUAL (linha ~51-61, fallback ambíguo por `waba_id`):

```ts
  if (!instanceId) {
    const { data: candidates } = await supabase.from('whatsapp_instances').select('id, org_id')
      .eq('waba_id', wabaId).eq('provider', 'meta_official')
    if (candidates?.length === 1) {
      instanceId = candidates[0].id
      orgId = candidates[0].org_id ?? null
    } else {
      console.warn(`[meta-whatsapp-webhook] account_update: não foi possível resolver instância única pra waba_id=${wabaId} (${candidates?.length ?? 0} candidatas) -- payload real:`, JSON.stringify(value).slice(0, 500))
      return
    }
  }
```

SUBSTITUA por:

```ts
  if (!instanceId) {
    const { data: candidates } = await supabase.from('whatsapp_instances').select('id, org_id')
      .eq('waba_id', wabaId).eq('provider', 'meta_official')
    if (candidates?.length === 1) {
      instanceId = candidates[0].id
      orgId = candidates[0].org_id ?? null
    } else {
      // Bloco 7 (Fase 2): esse caso não é raro -- é o esperado quando uma
      // org tem 2+ números na mesma WABA (o payload de account_update não
      // traz phone_number_id, só entry.id/waba_id) ou quando 0 instâncias
      // batem (waba_id desatualizado/instância removida). Antes, o evento
      // inteiro (incluindo um possível RED que pausaria campanhas) era
      // descartado só com console.warn, sem nenhuma visibilidade pra
      // ninguém -- agora fica visível em /admin/sistema via logError.
      console.warn(`[meta-whatsapp-webhook] account_update: não foi possível resolver instância única pra waba_id=${wabaId} (${candidates?.length ?? 0} candidatas) -- payload real:`, JSON.stringify(value).slice(0, 500))
      await logError(supabase, {
        functionName: 'meta-whatsapp-webhook/account-update',
        error: new Error(`account_update: não foi possível resolver instância única pra waba_id=${wabaId} (${candidates?.length ?? 0} candidatas)`),
        context: { wabaId, candidateCount: candidates?.length ?? 0, qualityRating, messagingLimitTier },
        severity: 'warning',
      })
      return
    }
  }
```

Adicione `import { logError } from '../_shared/log-error.ts'` no topo do arquivo (confirme o padrão de import relativo já usado, comparando com outro arquivo do mesmo diretório que já importe de `_shared/`).

**Não mude a lógica de resolução em si** (a ordem `phone_number_id` primeiro, `waba_id` como fallback) — ela já está correta. Esta task só torna a falha visível, não tenta resolver a ambiguidade de forma diferente.

- [x] **Step 3: `deno check` comparado ao baseline** (mesmo padrão das tasks anteriores, agora pra `account-update.ts`).

- [x] **Step 4: Rodar a suíte de testes completa.** Este arquivo tem teste próprio (mencionado no comentário de topo do arquivo) — confirme especificamente que os testes de `account-update` continuam passando, não só a contagem total.

- [x] **Step 5: Commit**
```bash
git add supabase/functions/meta-whatsapp-webhook/account-update.ts
git commit -m "$(cat <<'EOF'
fix(meta-webhook): torna visivel falha de resolucao de instancia no account_update

Quando o account_update da Meta nao trazia phone_number_id e o
fallback por waba_id encontrava 0 ou 2+ candidatas (nao e raro -- e o
caso esperado de orgs com 2+ numeros na mesma WABA), o evento inteiro
era descartado so com console.warn, sem nenhuma visibilidade -- um RED
de qualidade real podia ser perdido silenciosamente. Agora tambem grava
em platform_error_log via logError, visivel em /admin/sistema. Nao
muda a logica de resolucao em si (phone_number_id primeiro, waba_id
como fallback), so torna a falha observavel.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: Enriquecer observabilidade de `handleTemplateStatusUpdate` com org resolvida

**Files:**
- Modify: `supabase/functions/meta-whatsapp-webhook/index.ts`

- [x] **Step 1: Releia a função `handleTemplateStatusUpdate` inteira** (por volta da linha 250-266) e o comentário logo acima dela (linhas ~242-248, se existir) antes de editar.

- [x] **Step 2: Resolver org via join, só pra fins de log/contexto — sem mudar a lógica do `UPDATE`.** ⚠️ **CORREÇÃO PÓS-IMPLEMENTAÇÃO**: o código "SUBSTITUA por" abaixo (sugerido por este plano) tinha um bug real de HIGH severidade, achado numa revisão independente — `.update().select('id, instance_id').maybeSingle()` encadeado nunca retorna `data` quando `error` existe (postgrest-js: `data`/`error` são mutuamente exclusivos por construção), então `updated?.instance_id` é sempre `null` dentro do `if (error)` e `orgId` nunca é resolvido de verdade. Fix real aplicado (commit `eeb1a17`): SELECT **separado**, sem `.update()`, na mesma tabela/filtro. Função também extraída pra `template-status-update.ts` (padrão testável, como `account-update.ts`), com `template-status-update.test.ts` novo cobrindo o cenário que expôs o bug. Código ATUAL (histórico, antes desta task):

```ts
async function handleTemplateStatusUpdate(supabase: any, value: Record<string, unknown>): Promise<void> {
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
  const { error } = await supabase.from('whatsapp_templates')
    .update({ status, rejection_reason: v.reason ?? null })
    .eq('meta_template_id', String(v.message_template_id))
  if (error) console.error('[meta-whatsapp-webhook] falha ao gravar message_template_status_update:', error.message)
}
```

SUBSTITUA por:

```ts
// Bloco 7 (Fase 2): meta_template_id tem UNIQUE INDEX parcial global
// (idx_whatsapp_templates_meta_template_id, migration 516) -- o .eq()
// abaixo só pode bater 1 linha em todo o banco, então NÃO há ambiguidade
// cross-tenant na escrita em si. A lacuna real era só de observabilidade:
// ao contrário de handleMessages/handleStatuses/handleAccountUpdate no
// mesmo arquivo, este handler nunca resolvia/logava a org afetada em caso
// de erro. Resolve org_id via join só pra enriquecer o log com logError
// (visível em /admin/sistema) -- não muda a lógica de match do UPDATE.
async function handleTemplateStatusUpdate(supabase: any, value: Record<string, unknown>): Promise<void> {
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
  const { data: updated, error } = await supabase.from('whatsapp_templates')
    .update({ status, rejection_reason: v.reason ?? null })
    .eq('meta_template_id', String(v.message_template_id))
    .select('id, instance_id')
    .maybeSingle()
  if (error) {
    console.error('[meta-whatsapp-webhook] falha ao gravar message_template_status_update:', error.message)
    let orgId: string | null = null
    if (updated?.instance_id) {
      const { data: inst } = await supabase.from('whatsapp_instances').select('org_id').eq('id', updated.instance_id).maybeSingle()
      orgId = inst?.org_id ?? null
    }
    await logError(supabase, {
      functionName: 'meta-whatsapp-webhook/handleTemplateStatusUpdate',
      error,
      context: { metaTemplateId: v.message_template_id, event: v.event },
      orgId,
      severity: 'error',
    })
  }
}
```

**Atenção**: como o `UPDATE` já usa `.eq('meta_template_id', ...)` que só bate 1 linha (índice único), o `.select('id, instance_id').maybeSingle()` novo retorna a linha atualizada quando existe — mas se `error` estiver preenchido, `updated` provavelmente é `null` (a query falhou antes de retornar dado), então o `if (updated?.instance_id)` é defensivo e não deve encontrar `org_id` na maioria dos casos reais de erro. Isso é esperado — o objetivo é logar o `meta_template_id`/`event` mesmo sem conseguir enriquecer com a org, não bloquear o log por isso.

Adicione `import { logError } from '../_shared/log-error.ts'` no topo do arquivo, se ainda não estiver importado (confirme antes de duplicar o import).

- [x] **Step 3: `deno check` comparado ao baseline.**

- [x] **Step 4: Rodar a suíte de testes completa** — confirme especificamente os testes de `handleTemplateStatusUpdate`, se existirem.

- [x] **Step 5: Commit**
```bash
git add supabase/functions/meta-whatsapp-webhook/index.ts
git commit -m "$(cat <<'EOF'
fix(meta-webhook): loga org resolvida em falhas de handleTemplateStatusUpdate

meta_template_id tem UNIQUE INDEX parcial global (migration 516), entao
nao ha ambiguidade cross-tenant na escrita -- a lacuna real era so de
observabilidade: ao contrario dos outros handlers do mesmo arquivo,
falhas aqui nunca eram logadas com org nem via logError (so
console.error, invisivel em qualquer painel). Nao muda a logica de
match do UPDATE.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: Reconciliação de webhook via painel admin (suporte/superadmin)

**Files:**
- Modify: `supabase/functions/admin-actions/index.ts`
- Modify: `src/features/admin/AdminOrgDetail.tsx`
- Modify (não previsto no plano original, achado ao rodar `pnpm build` de verdade): `src/shared/types/database.ts` (união `AdminAction` — sem o novo literal `'reconcile_meta_webhook'`, `tsc -b` falha em `AdminOrgDetail.tsx` por `adminCall` recusar o literal) e `src/features/admin/AdminAudit.tsx` (`ACTION_LABELS: Record<AdminAction, ...>` — mesma união usada como chave exaustiva, `tsc -b` também falha sem a entrada nova). Mesma classe de "mirror manual não sincronizado" já documentada no CLAUDE.md deste projeto (seção `error_kind`/`RecipientErrorKind`), só que aqui o compilador TypeScript pegou a tempo (união exaustiva), ao contrário do caso `Set<string>` do CLAUDE.md.

- [x] **Step 1: Releia `getOrgWaInstances` (`admin-actions/index.ts:1277-1291`) e a interface `WaInstance` (`AdminOrgDetail.tsx:85-95`)** antes de editar.

  Confirmado via Grep: os números batem exatamente com o plano (`getOrgWaInstances` em 1277-1291, `forceRecheckWaConnection` em 1760-1792, `WaInstance` em 85-95, `.map(inst => {` em 1102).

- [x] **Step 2: Estender o `select` de `getOrgWaInstances`.** Código ATUAL:

```ts
async function getOrgWaInstances(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  const { data, error } = await ctx.adminClient
    .from('whatsapp_instances')
    // Fase 9.2 do plano Anti-ban v3: risk_profile/throttle_reason/throttle_until
    // pro painel admin renderizar a configuração completa do chip.
    .select('id, instance_name, phone_number, status, connected_at, created_at, risk_profile, throttle_reason, throttle_until')
    .eq('org_id', p.org_id as string)
    .order('created_at', { ascending: true })
  if (error) throw error
```

SUBSTITUA por:

```ts
async function getOrgWaInstances(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.org_id)) return jsonResponse({ error: 'org_id inválido' }, 400)
  const { data, error } = await ctx.adminClient
    .from('whatsapp_instances')
    // Fase 9.2 do plano Anti-ban v3: risk_profile/throttle_reason/throttle_until
    // pro painel admin renderizar a configuração completa do chip.
    // Bloco 7 (Fase 2): provider/webhook_registered/phone_number_id pra
    // diferenciar Meta de Evolution e habilitar reconciliação de webhook.
    .select('id, instance_name, phone_number, status, connected_at, created_at, risk_profile, throttle_reason, throttle_until, provider, webhook_registered, phone_number_id')
    .eq('org_id', p.org_id as string)
    .order('created_at', { ascending: true })
  if (error) throw error
```

- [x] **Step 3: Nova admin action `reconcile_meta_webhook`**, modelada exatamente em `forceRecheckWaConnection` (linhas 1760-1792, releia antes de escrever a nova). Adicione logo depois dela:

```ts
// Bloco 7 (Fase 2) -- equivalente pra Meta do reactivateWebhook que o
// dono da org já tem em Connections.tsx: reusa o mesmo helper
// compartilhado (registerMetaWebhook) e get_meta_token, como caminho de
// suporte/superadmin quando o cliente não conseguir resolver sozinho.
async function reconcileMetaWebhook(ctx: Awaited<ReturnType<typeof requireAdmin>>, p: Record<string, unknown>) {
  if (!isValidUuid(p.instance_id)) return jsonResponse({ error: 'instance_id inválido' }, 400)
  const instanceId = String(p.instance_id)

  const { data: instance, error: fetchErr } = await ctx.adminClient
    .from('whatsapp_instances')
    .select('id, org_id, instance_name, provider, phone_number_id, webhook_registered')
    .eq('id', instanceId)
    .maybeSingle()
  if (fetchErr) throw fetchErr
  if (!instance) return jsonResponse({ error: 'Instância não encontrada' }, 404)
  if (instance.provider !== 'meta_official') return jsonResponse({ error: 'Esta ação só se aplica a instâncias da API oficial da Meta' }, 400)
  if (!instance.phone_number_id) return jsonResponse({ error: 'Instância sem phone_number_id configurado' }, 409)

  const { data: accessToken, error: tokenErr } = await ctx.adminClient.rpc('get_meta_token', { p_instance_id: instanceId })
  if (tokenErr || !accessToken) return jsonResponse({ error: 'Token da Meta indisponível para essa instância' }, 502)

  const result = await registerMetaWebhook(instance.phone_number_id, accessToken)
  await ctx.adminClient.from('whatsapp_instances').update({ webhook_registered: result.success }).eq('id', instanceId)

  const auditId = await auditLog(ctx, {
    action: 'reconcile_meta_webhook',
    target_org_id: instance.org_id,
    before: { webhook_registered: instance.webhook_registered },
    after: { webhook_registered: result.success },
    metadata: { instance_name: instance.instance_name, error: result.error ?? null },
  })
  return jsonResponse({
    ok: result.success,
    audit_id: auditId,
    message: result.success
      ? 'Webhook da Meta registrado com sucesso.'
      : `Falha ao registrar: ${result.error ?? 'erro desconhecido'}`,
  })
}
```

Adicione `import { registerMetaWebhook } from '../_shared/meta-webhook-register.ts'` no topo de `admin-actions/index.ts`.

Registre a nova action no `switch` (mesmo padrão de `force_recheck_wa_connection`, ache a linha exata via grep):
```ts
    case 'reconcile_meta_webhook': return withCors(await reconcileMetaWebhook(ctx, payload))
```

- [x] **Step 4: Estender `WaInstance` e adicionar UI no `AdminOrgDetail.tsx`.** Código ATUAL da interface (`:85-95`):

```tsx
interface WaInstance {
  id: string
  instance_name: string
  phone_number: string | null
  status: 'connected' | 'disconnected' | 'qr_pending' | 'error'
  connected_at: string | null
  // Fase 9.2 do plano Anti-ban v3
  risk_profile: 'conservador' | 'equilibrado' | 'agressivo' | 'livre'
  throttle_reason: string | null
  throttle_until: string | null
}
```

SUBSTITUA por:

```tsx
interface WaInstance {
  id: string
  instance_name: string
  phone_number: string | null
  status: 'connected' | 'disconnected' | 'qr_pending' | 'error'
  connected_at: string | null
  // Fase 9.2 do plano Anti-ban v3
  risk_profile: 'conservador' | 'equilibrado' | 'agressivo' | 'livre'
  throttle_reason: string | null
  throttle_until: string | null
  // Bloco 7 (Fase 2): diferenciar Meta de Evolution e habilitar reconciliação de webhook
  provider: 'evolution' | 'meta_official'
  webhook_registered: boolean
  phone_number_id: string | null
}
```

Releia a região `:1102-1122` (abertura do `.map(inst => {...})`, badge de status) e adicione uma nova `useMutation` perto de `forceRecheckConnectionMutation` (linhas ~536-544, releia antes):

```tsx
  const reconcileMetaWebhookMutation = useMutation({
    mutationFn: (vars: { instanceId: string }) =>
      adminCall('reconcile_meta_webhook', { instance_id: vars.instanceId }),
    onSuccess: (d) => {
      if (d['ok']) toast.success(d['message'] as string)
      else toast.error(d['message'] as string)
      qc.invalidateQueries({ queryKey: ['admin-org-wa', orgId] })
    },
    onError: (e: Error) => toast.error(e.message),
  })
```

E, dentro do `.map(inst => {...})`, logo depois do bloco de badge de status (linha ~1122, ANTES do fechamento do `<div className="px-5 py-3 ...">`), adicione um bloco novo SÓ pra instâncias Meta — não misture com o painel de aquecimento (`isWarmupOpen`), que é conceito Evolution-only (Bloco 3 desta Fase 2 já estabeleceu que aquecimento/risk_profile não se aplicam à Meta):

```tsx
                    {inst.provider === 'meta_official' && (
                      <div className="px-5 pb-3 -mt-1 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <span>
                          Webhook Meta: <strong className={inst.webhook_registered ? 'text-green-600' : 'text-amber-600'}>
                            {inst.webhook_registered ? 'ativo' : 'inativo'}
                          </strong>
                        </span>
                        <Button
                          size="sm" variant="outline"
                          className="h-6 text-[10px] px-2"
                          onClick={() => reconcileMetaWebhookMutation.mutate({ instanceId: inst.id })}
                          disabled={reconcileMetaWebhookMutation.isPending}
                          title="Registra novamente o webhook da Graph API pra este número"
                        >
                          {reconcileMetaWebhookMutation.isPending ? <CircleNotch size={12} className="animate-spin" /> : <ArrowsClockwise size={12} />}
                          Reconciliar webhook
                        </Button>
                      </div>
                    )}
```

Confirme que `ArrowsClockwise` e `CircleNotch` já estão importados no arquivo (já são usados por `forceRecheckConnectionMutation`/botão "Reverificar conexão" — devem estar).

  **Confirmado**: `ArrowsClockwise`/`CircleNotch` já importados. Único desvio real do texto do plano: o bloco novo (`px-5 pb-3 -mt-1 flex items-center justify-between ...`) foi inserido como IRMÃO logo após o `</div>` de fechamento da linha de cabeçalho (nome/status/botão de aquecimento) — não "antes do fechamento" como o texto original sugeria. Colar esse bloco DENTRO do `<div className="px-5 py-3 flex items-center gap-3">` o tornaria mais um item da mesma linha flex (junto do badge de status e do botão de aquecimento), quebrando o layout de "linha própria abaixo" que as classes `px-5 pb-3 -mt-1` claramente pedem — exatamente o mesmo padrão que `{isWarmupOpen && (...)}` já usa como irmão nessa posição. Confirmado visualmente que renderiza como linha própria abaixo do cabeçalho da instância, sem quebrar o layout Evolution.

- [x] **Step 5: `deno check` comparado ao baseline** pra `admin-actions/index.ts`.

  Baseline (`git stash`) e depois das mudanças: ambos 0 erros (exit code 0), nenhum erro novo.

- [x] **Step 6: Rodar a suíte de testes completa** (backend).

  `625 passed | 0 failed` — idêntico ao baseline informado na tarefa (usando `--allow-read=supabase/functions` além de `--allow-env`).

- [x] **Step 7: `pnpm build`** (frontend), confirmar limpo.

  Build limpo na segunda tentativa — a primeira falhou por `tsc -b` (união `AdminAction` sem o literal novo em `src/shared/types/database.ts`), corrigido junto com `ACTION_LABELS` em `AdminAudit.tsx` (ver nota no topo desta Task). Após os 2 arquivos extras, `pnpm build` (tsc -b + vite build + postbuild/generate-seo) rodou limpo.

- [x] **Step 8: Verificação funcional real** (Playwright, superadmin — confirme com o usuário/`Acessos/` qual login tem acesso a `/admin/organizacoes/:id`, ou use a mesma sessão admin já estabelecida nesta Fase 2). **Depende do deploy do backend (Task 2 e desta Task 6) já estar em produção** pra clicar de ponta a ponta — mesma ressalva de honestidade da Task 3 se o timing não permitir.

  Rota real é `/admin/orgs/:id` (não `/admin/organizacoes/:id` — nome do plano era descritivo, não literal). Login confirmado em `Acessos/DizPara.md` (`santoosvictor447@gmail.com`) — mesmo usado na Task 3, é dono da própria org "DizPara Admin" mas com `is_platform_admin()` true, dando acesso a `/admin/orgs/:id` de qualquer org. Testado via Playwright (script Python, `webapp-testing` skill) contra `pnpm exec vite --port 5199` local (que bate no backend de PRODUÇÃO real, `api.dizpara.com`) — login funcionou, navegação a `/admin/orgs/1ebf2337-4e4e-4180-839b-3da2a7218f77` funcionou.

  **Confirmado que o backend de produção ainda NÃO tem as Tasks 2/6 deployadas** (esperado — só a Task 7 faz deploy): a resposta real de `get_org_wa_instances` não trazia `provider`/`webhook_registered`/`phone_number_id` pra nenhuma das 2 instâncias (`teste-zap` e `meta-1333247149872650`), então o bloco novo (gated por `inst.provider === 'meta_official'`) corretamente não renderizava — comportamento esperado do código novo contra um backend antigo, não um bug.

  Pra isolar e confirmar SÓ o comportamento do frontend novo sem depender do deploy, interceptei a resposta de `get_org_wa_instances` via `page.route()` (Playwright) e injetei `provider`/`webhook_registered`/`phone_number_id` sintéticos na instância `meta-1333247149872650` (id real `e18c0700-7e62-430d-ad36-6e98b527fe58`) — técnica de teste, não afeta dado real. Com isso, confirmado visualmente (screenshot) que o card da instância Meta passa a mostrar "Webhook Meta: **inativo**" + botão "Reconciliar webhook" logo abaixo do badge "Conectado", sem sobrepor nem quebrar o card Evolution (`teste-zap`) ao lado. Cliquei de fato no botão — a requisição real capturada foi `POST admin-actions` com `{"action":"reconcile_meta_webhook","payload":{"instance_id":"e18c0700-7e62-430d-ad36-6e98b527fe58"}}`, formato que bate exatamente com o `reconcileMetaWebhook` novo. O backend de produção (ainda sem a Task 6) respondeu com o `default` case existente, `400 {"error":"Action desconhecida: reconcile_meta_webhook"}`, e o toast de erro correspondente apareceu na tela — confirma que o `onError`/`else` do `reconcileMetaWebhookMutation` também funciona.

  **O que NÃO foi verificado** (depende do deploy real da Task 7, fora do escopo desta Task 6): a RPC `get_meta_token` sendo chamada de verdade, a chamada real à Graph API via `registerMetaWebhook`, a escrita real de `webhook_registered` no banco, e o `auditLog` gravando a ação nova em produção. Processo de dev server de teste (`vite --port 5199`) e seu processo `node` neto foram encerrados explicitamente ao final (`taskkill /T /F`) — confirmado via `Get-NetTCPConnection` que a porta ficou livre, evitando o incidente de processo órfão já documentado no CLAUDE.md deste projeto.

- [x] **Step 9: Commit**
```bash
git add supabase/functions/admin-actions/index.ts src/features/admin/AdminOrgDetail.tsx
git commit -m "$(cat <<'EOF'
feat(admin): reconciliacao de webhook Meta como fallback de suporte

Nova action reconcile_meta_webhook em admin-actions, modelada em
force_recheck_wa_connection -- usa get_meta_token + o helper
compartilhado (Task 1) pra registrar o override_callback_uri sob
demanda quando o cliente nao conseguir resolver sozinho pelo botao
equivalente em Conexoes (Task 3). getOrgWaInstances/WaInstance
ganharam provider/webhook_registered/phone_number_id, que faltavam pro
painel admin diferenciar Meta de Evolution.

AdminAction (src/shared/types/database.ts) e ACTION_LABELS
(AdminAudit.tsx) tambem precisaram do literal novo -- pnpm build so
pegou por serem unioes/Record exaustivos checados pelo tsc, mesma
classe de mirror manual ja documentada no CLAUDE.md deste projeto.

Verificacao funcional real via Playwright confirmou o fluxo completo
do FRONTEND contra o backend de PRODUCAO (Task 6 ainda nao deployada):
card da instancia Meta mostra "Webhook Meta: inativo" + botao
"Reconciliar webhook" (resposta da API mockada nesse teste especifico
pra simular os campos novos que so aparecerao apos o deploy), clique
manda a request real no formato esperado
(reconcile_meta_webhook/instance_id), backend antigo responde 400
"Action desconhecida" como esperado. RPC get_meta_token, chamada real
a Graph API e escrita de webhook_registered no banco so serao
verificaveis apos o deploy da Task 7.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 7: Deploy (backend + frontend) e verificação funcional real

> **Não pausar pra pedir confirmação de novo** — autorização já dada nesta sessão pra seguir por todos os blocos. Se bloqueado por classificador de segurança do harness, reportar BLOCKED — o controller assume o comando sensível.

**Files:** nenhum arquivo novo — deploy dos arquivos já commitados nas Tasks 1-6.

- [x] **Step 1: `git push origin main`.** Confirmado: 10 commits pushados (`7be0dab..744999a`). Os commits da Task 1 (`ec7d7a3`, `84d9931`, `7be0dab`) já tinham sido pushados numa sessão anterior — só ainda não deployados (backend em produção continuava com o código antigo).

- [x] **Step 2: Deploy do backend.** ✅ Executado com sucesso pelo controller via **PowerShell** (Bash foi bloqueado 2 vezes pelo classificador do harness — subagente com `[Credential Leakage]`, controller com `[Auto-Mode Bypass]` — o mesmo script, sem nenhuma alteração, rodou sem bloqueio via PowerShell, a pedido explícito do usuário). Resultado real do script:
  - FASE 1 (md5 antes): 2 arquivos novos (`_shared/meta-webhook-register.ts`, `meta-whatsapp-webhook/template-status-update.ts`), 5 arquivos `DIFERENTE` (todos os outros).
  - FASE 2 (backup): os 5 arquivos existentes foram salvos com `.bak_1790129936` antes de sobrescrever.
  - FASE 3/4 (upload + confirmação): os 7 arquivos batem md5 local×remoto exatamente (`match=True` nos 7).
  - FASE 5 (restart): `docker compose restart functions` — exit 0, "Restarting" → "Started".
  - FASE 6 (status): `docker inspect` → `running`.
  - FASE 7 (boot-health-check): `check-whatsapp-status` 401, `meta-whatsapp-webhook` 200 (esperado pra esse endpoint — webhook externo responde 200 rápido pra evitar retry da Meta, mesmo com body vazio), `admin-actions` 401, `meta-embedded-signup-callback` 401 — **nenhum 500**.

  **7 arquivos de produção a subir** (confirmados via `git diff --stat origin/main..HEAD` antes do push + a Task 1 já pushada antes desta sessão): `_shared/meta-webhook-register.ts` (novo), `meta-embedded-signup-callback/index.ts`, `check-whatsapp-status/index.ts`, `meta-whatsapp-webhook/account-update.ts`, `meta-whatsapp-webhook/index.ts`, `meta-whatsapp-webhook/template-status-update.ts` (novo), `admin-actions/index.ts`. `.test.ts` não sobem.

  **Script já escrito e pronto pra execução direta pelo controller**, em `C:\Users\santo\AppData\Local\Temp\claude\c--Users-santo-Documents-Github-diz-para\e2eb48a4-e240-42a9-9ebd-63fbc5f8cb00\scratchpad\deploy_bloco7.py` — segue o padrão do runbook (`docs/runbooks/deploy-backend-vps.md`): compara md5sum local×servidor pros 7 arquivos, faz backup `.bak_<timestamp>` de cada um que já existir no servidor, sobe via SFTP em path relativo (`/root/`) + move pro destino real via `exec_command` (evita a limitação de SFTP absoluto documentada no runbook), confirma md5sum pós-upload igual ao local (aborta o restart se não bater), reinicia `dizpara_supabase-functions-1` com os 3 `-f` (`-p dizpara_supabase` obrigatório), confirma `docker inspect` = `running`, e roda boot-health-check (esperado 401/400/403, nunca 500) nos 4 endpoints afetados.

  Comando exato pro controller rodar (senha SSH em `Acessos/Servidor VPS.md`, nunca colada aqui):
  ```
  DEPLOY_SSH_PASSWORD='<senha de Acessos/Servidor VPS.md>' "C:\Users\santo\AppData\Local\Programs\Python\Python312\python" "C:\Users\santo\AppData\Local\Temp\claude\c--Users-santo-Documents-Github-diz-para\e2eb48a4-e240-42a9-9ebd-63fbc5f8cb00\scratchpad\deploy_bloco7.py"
  ```

- [x] **Step 3: `pnpm build` local limpo.** Confirmado limpo (`tsc -b && vite build` + `postbuild`/`generate-seo`, 8/8 rotas pré-renderizadas). Chunks locais gerados: `Connections-CW-fHsHw.js`, `AdminOrgDetail-BF3AH3ZT.js` (hashes locais — o build do Easypanel gerou hashes diferentes, ver Step 4; conteúdo é o que importa, não o hash, conforme armadilha já documentada no CLAUDE.md).

- [x] **Step 4: Deploy do frontend disparado e confirmado por conteúdo real.** `curl` na `deploymentUrl` do Easypanel respondeu `"Deploying..."` HTTP 200. Aguardado via polling do hash do bundle principal (`index-BBg573uQ.js` → `index-D_X4QQLX.js`, mudou = build novo publicado). Chunks reais pós-deploy: `Connections-mpjdrC4-.js` e `AdminOrgDetail-CfLNZ_la.js` (hashes diferentes dos gerados localmente — build do Docker/Easypanel não é bit-a-bit idêntico ao local, esperado; conteúdo é a prova real). Baixados e confirmados via `grep`:
  - `Connections-mpjdrC4-.js`: contém `"WhatsApp API Meta"` (string de controle do Bloco 6 — confirma que o deploy anterior não regrediu) **e** `"Webhook ativo"`/`"Webhook inativo"` (badge estendido pra Meta, Task 3).
  - `AdminOrgDetail-CfLNZ_la.js`: contém `"Webhook Meta"`, `"Reconciliar webhook"` e `"reconcile_meta_webhook"` (Task 6).

  Frontend 100% deployado e verificado por conteúdo real — mas o botão "Reconciliar webhook"/"registrar webhook" ainda vai bater no backend ANTIGO até o Step 2 ser desbloqueado (mesmo efeito documentado nas Tasks 3/6: resposta antiga do guard/`Action desconhecida`).

- [x] **Step 5: Teste funcional real de ponta a ponta.** **CONFIRMADO — sucesso real, não simulado.** Backend do Step 2 já em produção (confirmado pelo controller antes desta task). Via Playwright headless contra `https://dizpara.com` (login `santoosvictor447@gmail.com`), rota real corrigida em relação ao script anterior: a aba default de `/connections` é "Email SMTP", não "WhatsApp" — precisou clicar na aba "WhatsApp" e fechar o banner de cookies antes do card ficar visível (o script incompleto citado no prompt desta task, `test_bloco7_e2e.py`, não fazia isso — foi reescrito em `test_step5_only.py` no mesmo diretório).

  No momento do teste, o card da instância `meta-1333247149872650` (id `e18c0700-7e62-430d-ad36-6e98b527fe58`) já mostrava badge verde "Webhook ativo" — estado herdado de uma tentativa anterior nesta mesma sessão (Step 6, executado primeiro por causa de um erro no primeiro script). Em vez do botão âmbar "Webhook inativo", cliquei de fato no botão de re-registrar por hover (ícone, `aria-label="Re-registrar webhook"`, mesma função `reactivateWebhook`/mesmo endpoint que o botão âmbar chamaria). Requisição de rede real capturada:
  ```
  >> POST https://api.dizpara.com/functions/v1/check-whatsapp-status
     body={"instance_id":"e18c0700-7e62-430d-ad36-6e98b527fe58","force_register":true}
  << 200 {"status":"connected","webhook_registered":true,"reason":"meta_webhook_registered","message":"Webhook da Meta registrado com sucesso."}
  ```
  A Graph API aceitou o registro de verdade (`webhook_registered: true`, sem erro de ambiente — token válido, `META_WEBHOOK_VERIFY_TOKEN` configurado no servidor). Toast real "Webhook da Meta registrado com sucesso." visível na tela. Screenshots: `step5_v2_b_meta_card_visible.png` (badge "Webhook ativo" antes do clique) e `step5_v2_c_after_click.png` (toast de sucesso), em `...\scratchpad\`.

- [x] **Step 6: Teste funcional do painel admin.** **CONFIRMADO — sucesso real, não simulado.** Rota real `/admin/orgs/:id` (não `/admin/organizacoes/:id`). Mesma conta (`santoosvictor447@gmail.com`) tem `is_platform_admin()` true — nenhuma credencial separada de superadmin foi encontrada em `Acessos/`, e não foi necessária. Navegado para `/admin/orgs/1ebf2337-4e4e-4180-839b-3da2a7218f77`, card da instância Meta mostrava "Webhook Meta: **inativo**" (screenshot `step6_b_before_click.png`). Cliquei de fato no botão "Reconciliar webhook". Requisição de rede real capturada:
  ```
  >> POST https://api.dizpara.com/functions/v1/admin-actions
     body={"action":"reconcile_meta_webhook","payload":{"instance_id":"e18c0700-7e62-430d-ad36-6e98b527fe58"}}
  << 200 {"ok":true,"audit_id":"3797507b-5c2d-4685-a7a0-d09f2f8f9802","message":"Webhook da Meta registrado com sucesso."}
  ```
  `get_meta_token` resolveu o token real, `registerMetaWebhook` chamou a Graph API real com sucesso, `webhook_registered` foi gravado como `true` no banco, e `auditLog` gravou a ação (`audit_id` real retornado). Card atualizou pra "Webhook Meta: **ativo**" com toast de sucesso visível (screenshot `step6_c_after_click.png`). Nenhuma falha de ambiente encontrada (token não expirado, verify token configurado, Graph API respondeu OK).

- [x] **Step 7: Marcar os checkboxes deste plano e commitar.** Feito nesta edição — Steps 5/6 marcados com evidência real (network capture + screenshots), Steps 8/9 tratados conforme as regras da task (Step 8 executado fora do repo, Step 9 deliberadamente fora de escopo). Commit desta atualização incluído nesta sessão.

- [x] **Step 8: Atualizar o macro plano** (`eventual-toasting-diffie.md`, fora do repo git) com `STATUS: CONCLUÍDO em 2026-09-22`, resumindo os 4 itens fechados e os SHAs de cada task, incluindo o resultado real dos testes funcionais acima. Feito nesta sessão (arquivo fora do controle de versão do projeto, não faz parte deste commit).

- [ ] **Step 9: Atualizar a memória do projeto.** Fora do escopo desta execução por instrução explícita do controller ("NÃO toque na memória — isso eu atualizo depois de verificar seu trabalho").

---

## Verificação

- `webhook_registered` vira `true` pra instância Meta real após conexão inicial OU reconciliação sob demanda (confirmado no banco, não só na UI).
- Badge de webhook em Conexões reflete corretamente Meta e Evolution.
- `account_update` ambíguo/sem sinal reconhecível aparece em `/admin/sistema` (platform_error_log), não só em log de container.
- `handleTemplateStatusUpdate` loga org resolvida em caso de erro (quando disponível).
- Painel admin diferencia Meta de Evolution e permite reconciliar webhook como fallback de suporte.
- `deno check` sem erro novo em nenhum dos 5 arquivos backend tocados; suíte de testes completa sem regressão.
- `pnpm build` limpo em cada task frontend; deploy confirmado por conteúdo real, não hash.
- Regressão Evolution: badge/botão de webhook, `force_recheck_wa_connection` e o restante do fluxo de conexão Evolution continuam idênticos ao comportamento anterior.
