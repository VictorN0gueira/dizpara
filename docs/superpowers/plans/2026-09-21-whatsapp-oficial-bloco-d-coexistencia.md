# Bloco D — Coexistência (WhatsApp Oficial) — Plano de Implementação

> **STATUS: CONCLUÍDO (código) em 2026-09-21 — teste E2E real PENDENTE.** 8 tasks implementadas, revisadas e deployadas em produção. Migration 523 aplicada (`is_on_biz_app`/`platform_type` em `whatsapp_instances`, tabelas `whatsapp_history_sync_log`/`whatsapp_synced_contacts`). 6 arquivos de Edge Function redeployados, boot-health-check limpo (nenhum 500), frontend deployado e confirmado por string literal real no chunk `Connections-*.js`. Suíte final: 600 testes passando, 0 regressão.
>
> **Achado real crítico, verificado ao vivo antes de prosseguir**: a Task 2 introduziu uma validação `debug_token` NOVA que passa a gatear TODA conexão Meta (não só coexistência) — sua suposição de formato (`data.granular_scopes[].scope`/`target_ids[]`) nunca tinha sido confirmada contra uma resposta real da Meta, e se estivesse errada quebraria a conexão de QUALQUER cliente novo tentando conectar o WhatsApp oficial (regressão bem mais grave que o escopo original da task). Verificado ao vivo pelo controller, ANTES de prosseguir pras tasks seguintes: usando o token real já armazenado (via `get_meta_token()`) da instância conectada da org "DizPara Admin", uma chamada real a `GET /debug_token` confirmou que o formato bate exatamente, e que o `waba_id` real (`1105369255236698`) está de fato entre os `target_ids` retornados. Risco eliminado antes de virar produção.
>
> **Divergências reais entre o plano e o código** (todas documentadas nos commits individuais): `resolveInstanceByPhoneNumberId` (assumida pelo plano) não existe — a resolução de instância no roteamento do webhook é inline, mesmo padrão em todos os 3 handlers novos (echo/contatos/histórico). `blockIfDuplicatePhone` compartilhado não precisou de nenhuma mudança — a exclusão de reconexão (`c.id !== existing?.id`) já existia antes do Bloco D; só a mensagem de erro precisou diferenciar Evolution de outra org.
>
> **O que fica PENDENTE de teste ao vivo** (não é bug, é limitação real de ambiente, mesma classe já documentada no Bloco 0): o fluxo E2E completo de coexistência — popup real → onboarding → disparo de sync → `smb_app_state_sync`/`history` chegando pelo webhook → echo de mensagem enviada pelo celular — exige um número de telefone real já ativo no WhatsApp Business App do celular, indisponível nesta sessão. Também não foi feito um reconnect real da instância Meta já conectada (evitado por ser a conexão de produção real — reconectar via popup da Meta não foi considerado seguro de automatizar); a evidência de não-regressão do fluxo Cloud-API-puro vem da suíte de 600 testes + da confirmação de que a instância conectada permaneceu com o mesmo estado (`status='connected'`, sem mudança) depois do deploy.
>
> **Próximo passo do macro plano**: só falta o Bloco F (Painel dedicado), que consome os dados de custo/qualidade/templates que já existem graças aos Blocos C/E, e pode incluir a UI de acompanhamento de coexistência deste bloco.

> **Para quem for executar:** USE o skill `superpowers:subagent-driven-development` para implementar este plano tarefa por tarefa. Passos usam `- [ ]` para rastreamento.

**Goal:** Permitir que o cliente continue usando o WhatsApp Business App normalmente no celular **enquanto** a plataforma opera o mesmo número via Cloud API (Meta) — hoje isso não existe, o front-end só reconhece o evento do popup e bloqueia com "ainda não é suportado".

**Arquitetura:** Reaproveita a mesma instância `whatsapp_instances` já usada pro Cloud API puro (a coexistência é uma PROPRIEDADE da conexão — `is_on_biz_app`/`platform_type` — não uma segunda instância). Reaproveita `findLead` (candidatos DDI/9º dígito, já duplicada em `meta-whatsapp-webhook`) pra casar echo/histórico com leads existentes. Nova tabela `whatsapp_history_sync_log` pra rastrear progresso de sincronização (não existe hoje, precedente mais próximo é o padrão de "log de fase" já usado no projeto). Nenhuma mudança em `blockIfDuplicatePhone` (a versão compartilhada, usada só pelo lado Evolution) — o ajuste necessário é só na checagem inline do lado Meta.

**Tech Stack:** Supabase self-hosted (Postgres + Edge Functions Deno), React/Vite, TypeScript.

**Incerteza real registrada (não é motivo pra não implementar, é motivo pra implementar defensivo):** os payloads exatos de `smb_message_echoes`/`smb_app_state_sync`/`history` da Meta NUNCA foram vistos ao vivo neste projeto — o desenho abaixo é baseado na documentação oficial da Meta e nas referências já lidas nesta sessão anterior (Chatwoot, evo-crm-community), não em payload real capturado. Cada handler deve logar o payload cru (`JSON.stringify(value).slice(0, 2000)`) na primeira execução em produção, e cada `if` de acesso a campo deve ser tolerante (optional chaining, nunca assumir presença). **O teste E2E completo deste bloco exige um número de telefone real já ativo no WhatsApp Business App do celular — indisponível nesta sessão** (mesma limitação já documentada no Bloco 0). As Tasks 1-7 são implementadas e deployadas com teste automatizado + verificação estática; a Task 8 documenta explicitamente o que fica pendente de teste ao vivo até haver esse número disponível.

---

### Task 1: Migration — schema de coexistência

**Files:**
- Create: `supabase/migrations/523_whatsapp_coexistence.sql`

- [x] **Step 1: Ler antes de escrever**

Ler `supabase/migrations/515_whatsapp_official_tables.sql` inteiro (schema-base de `whatsapp_instances` pro Meta) e `supabase/migrations/044_blacklist_optout.sql` (padrão de flag boolean+reason em `leads`, referência de estilo).

- [x] **Step 2: Escrever a migration**

```sql
-- Migration 523: Bloco D (Coexistência) da API oficial do WhatsApp.
--
-- 1. Duas colunas novas em whatsapp_instances pra marcar o modo de operação
--    da conexão Meta: is_on_biz_app (tri-state: true=coexistência confirmada,
--    false=Cloud-API-puro confirmado, null=ainda não determinado -- o mesmo
--    tri-state que o macro plano descreve pro fluxo de registro condicional)
--    e platform_type (espelha o campo que a própria Meta devolve em
--    GET /{phone_number_id}?fields=is_on_biz_app,platform_type).
--
-- 2. Tabela whatsapp_history_sync_log: rastreia o progresso dos 2 disparos
--    de sincronização inicial (smb_app_state_sync = contatos, history =
--    histórico de mensagem em 3 fases) que só podem ser feitos UMA VEZ cada
--    dentro de 24h após o onboarding de coexistência. Sem isso não dá pra
--    saber se um disparo já foi feito (evitar duplicar) nem mostrar
--    progresso na UI.
--
-- 3. Tabela whatsapp_synced_contacts: tracking informativo dos contatos que
--    a Meta sincroniza via smb_app_state_sync -- NÃO cria lead nenhum (o
--    DizPara é CRM de prospecção, não inbox, decisão já tomada no macro
--    plano). Serve só pra idempotência (não reprocessar o mesmo contato) e
--    pra eventualmente marcar num lead já existente que o contato saiu da
--    agenda do celular, sem apagar nada.

ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS is_on_biz_app boolean,
  ADD COLUMN IF NOT EXISTS platform_type text;

CREATE TABLE public.whatsapp_history_sync_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  sync_type text NOT NULL CHECK (sync_type IN ('smb_app_state_sync', 'history')),
  phase smallint NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'failed')),
  progress smallint NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  chunk_order integer,
  error_message text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (instance_id, sync_type, phase)
);

CREATE INDEX idx_whatsapp_history_sync_log_instance ON public.whatsapp_history_sync_log (instance_id);
CREATE INDEX idx_whatsapp_history_sync_log_org ON public.whatsapp_history_sync_log (org_id, requested_at DESC);

ALTER TABLE public.whatsapp_history_sync_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "whatsapp_history_sync_log_read_org_or_admin" ON public.whatsapp_history_sync_log
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id() OR public.is_platform_admin());
REVOKE ALL ON public.whatsapp_history_sync_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.whatsapp_history_sync_log TO authenticated;
GRANT INSERT, UPDATE ON public.whatsapp_history_sync_log TO service_role;

CREATE TABLE public.whatsapp_synced_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  phone text NOT NULL,
  matched_lead_id uuid REFERENCES public.leads(id) ON DELETE SET NULL,
  removed_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (instance_id, phone)
);

CREATE INDEX idx_whatsapp_synced_contacts_instance ON public.whatsapp_synced_contacts (instance_id);

ALTER TABLE public.whatsapp_synced_contacts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "whatsapp_synced_contacts_read_org_or_admin" ON public.whatsapp_synced_contacts
  FOR SELECT TO authenticated
  USING (org_id = public.my_org_id() OR public.is_platform_admin());
REVOKE ALL ON public.whatsapp_synced_contacts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.whatsapp_synced_contacts TO authenticated;
GRANT INSERT, UPDATE ON public.whatsapp_synced_contacts TO service_role;

COMMENT ON COLUMN public.whatsapp_instances.is_on_biz_app IS
  'Tri-state (Bloco D): true=coexistência confirmada com a Meta (NUNCA chamar /register nesse número), false=Cloud API pura confirmada, null=ainda não determinado.';
```

- [x] **Step 3: Dry-run via SSH**

```bash
docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres <<'EOF'
BEGIN;
-- colar o conteúdo da migration aqui
SELECT column_name FROM information_schema.columns WHERE table_name = 'whatsapp_instances' AND column_name IN ('is_on_biz_app', 'platform_type');
SELECT table_name FROM information_schema.tables WHERE table_name IN ('whatsapp_history_sync_log', 'whatsapp_synced_contacts');
ROLLBACK;
EOF
```

- [x] **Step 4: Aplicar de verdade e verificar** (mesmo padrão de dry-run trocando ROLLBACK por COMMIT, verificação fora de transação depois)

- [x] **Step 5: Commit**

```bash
git add supabase/migrations/523_whatsapp_coexistence.sql
git commit -m "feat(whatsapp): schema de coexistencia -- is_on_biz_app, sync log, contatos (Bloco D)"
```

---

### Task 2: Backend — registro condicional (tri-state) + validação `debug_token` + duplicate-phone reconnect

**Files:**
- Modify: `supabase/functions/meta-embedded-signup-callback/index.ts`
- Test: `supabase/functions/meta-embedded-signup-callback/index.test.ts` (ou nome real do arquivo de teste já existente — localizar pelo conteúdo)

**Contexto (confirmado por pesquisa desta sessão):** hoje a função SEMPRE chama `POST /{phone_number_id}/register` (região ~linha 277-285), o que desconecta o WhatsApp do celular do cliente — exatamente o oposto do que coexistência precisa. Não existe validação `GET /debug_token` do `code` contra o `waba_id`/`phone_number_id` recebidos do frontend (que hoje só passam por validação de FORMATO, `/^\d+$/`, não de pertencimento).

- [x] **Step 1: Ler a função inteira (445 linhas) e confirmar as variáveis reais disponíveis no ponto do `/register`** (região ~linha 126-302)

- [x] **Step 2: Adicionar validação via `GET /debug_token`, logo depois de obter o `accessToken` (troca do `code`)**

```typescript
// Bloco D: valida que o waba_id recebido do frontend realmente pertence ao
// token que acabamos de trocar -- sem isso, um cliente mal-intencionado
// poderia mandar o waba_id de OUTRA empresa no body e a função aceitaria
// (hoje só valida formato numérico, não pertencimento). Ver achado do
// macro plano, seção D.1.
const debugTokenRes = await fetch(
  `${GRAPH_BASE}/debug_token?input_token=${encodeURIComponent(accessToken)}&access_token=${encodeURIComponent(appAccessToken)}`,
  { signal: AbortSignal.timeout(10_000) },
)
if (!debugTokenRes.ok) {
  return jsonResponse({ error: 'Falha ao validar token com a Meta.' }, 502)
}
const debugTokenJson = await debugTokenRes.json()
const grantedWabaIds: string[] = (debugTokenJson?.data?.granular_scopes ?? [])
  .filter((s: { scope?: string }) => s.scope === 'whatsapp_business_management')
  .flatMap((s: { target_ids?: string[] }) => s.target_ids ?? [])
if (!grantedWabaIds.includes(waba_id)) {
  console.error(`[meta-embedded-signup-callback] waba_id ${waba_id} não está nos escopos concedidos ao token (Bloco D, validação debug_token)`)
  return jsonResponse({ error: 'waba_id não corresponde ao token autenticado.' }, 403)
}
```

Confirmar como obter `appAccessToken` (provavelmente `META_APP_ID`+`META_APP_SECRET` concatenados como `app_access_token`, ou uma env var já existente pro App Access Token — grep por `META_APP_SECRET`/`app_access_token` no arquivo e em `docs/ENV.md` antes de inventar uma nova env var).

- [x] **Step 3: Tornar o `/register` condicional (tri-state), logo antes da chamada atual**

```typescript
// Bloco D: NUNCA chamar /register num número de coexistência -- isso
// desconecta o WhatsApp do celular do cliente. Tri-state: true=coexistência
// confirmada (pula), false=Cloud API pura confirmada (registra),
// null=ainda não sabemos (consulta a Meta antes de decidir).
let isOnBizApp: boolean | null = existing?.is_on_biz_app ?? null
if (isOnBizApp === null) {
  const bizAppRes = await fetch(
    `${GRAPH_BASE}/${encodeURIComponent(phone_number_id)}?fields=is_on_biz_app,platform_type`,
    { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(10_000) },
  )
  if (bizAppRes.ok) {
    const bizAppJson = await bizAppRes.json()
    isOnBizApp = bizAppJson?.is_on_biz_app ?? false
    platformType = bizAppJson?.platform_type ?? null
  } else {
    console.warn('[meta-embedded-signup-callback] falha ao consultar is_on_biz_app -- assumindo Cloud API pura (fail-safe: registra, não deixa o número sem funcionar)')
    isOnBizApp = false
  }
}

let registerRes: Response | null = null
if (!isOnBizApp) {
  const pin = (isReconnect && existing?.meta_register_pin) ? existing.meta_register_pin : generatePin()
  registerRes = await fetch(`${GRAPH_BASE}/${encodeURIComponent(phone_number_id)}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ messaging_product: 'whatsapp', pin }),
    signal: AbortSignal.timeout(15_000),
  })
  // ... resto do tratamento de erro "already registered" que já existe, sem mudar
} else {
  console.log(`[meta-embedded-signup-callback] coexistência confirmada (is_on_biz_app=true) pra phone_number_id=${phone_number_id} -- pulando /register`)
}
```

Adaptar nomes de variável pro que existir de verdade no arquivo (`existing`/`isReconnect`/`generatePin` já devem existir — confirmar contra o código real).

- [x] **Step 4: Persistir `is_on_biz_app`/`platform_type` no upsert de `whatsapp_instances` que já existe na função**

- [x] **Step 5: Pular o health-check imediato pós-onboarding quando `isOnBizApp === true`** (dados da Meta demoram minutos pra propagar em conexão de coexistência — se existir algum health-check síncrono logo após o upsert, envolvê-lo em `if (!isOnBizApp)`)

- [x] **Step 6: Ajustar a checagem inline de duplicate-phone (região ~linha 226-265) pra reconhecer reconexão vs duplicata real**

```typescript
// Bloco D: se a "duplicata" encontrada é a MESMA org reconectando o MESMO
// phone_number_id (ex.: renovando onboarding, ou coexistência sendo
// confirmada depois de uma tentativa anterior), não é duplicata de verdade
// -- é uma atualização da própria conexão. Só bloquear duplicata de
// telefone entre ORGS diferentes ou entre provider='evolution' e
// provider='meta_official' na MESMA org (esse sim indicaria os dois canais
// entregando a mesma mensagem em duplicidade).
if (duplicateInstance && duplicateInstance.org_id === org.id && duplicateInstance.phone_number_id === phone_number_id) {
  console.log('[meta-embedded-signup-callback] reconexão do mesmo phone_number_id -- não é duplicata, prosseguindo')
} else if (duplicateInstance) {
  const viaEvolution = duplicateInstance.provider === 'evolution'
  return jsonResponse({
    error: viaEvolution
      ? `O número ${displayJson.display_phone_number} já está conectado via WhatsApp Web (Evolution) nesta organização. Desconecte-o primeiro em Conexões antes de usar o canal oficial da Meta no mesmo número.`
      : `O número ${displayJson.display_phone_number} já está conectado em outra organização da plataforma.`,
  }, 409)
}
```

Confirmar o nome real da variável que hoje guarda o resultado da checagem de duplicata (`duplicateInstance` é um nome de exemplo — usar o que existir de verdade no arquivo).

- [x] **Step 7: Testes** — cobrir: `debug_token` rejeita `waba_id` fora do escopo concedido; `isOnBizApp=true` pula `/register`; `isOnBizApp=false` registra normalmente; reconexão do mesmo `phone_number_id`/org não é tratada como duplicata; duplicata real (Evolution, mesma org) retorna a mensagem certa.

- [x] **Step 8: `deno check` contra baseline, suíte completa, commit**

```bash
git add supabase/functions/meta-embedded-signup-callback/
git commit -m "feat(whatsapp): registro condicional (tri-state) + validacao debug_token (Bloco D)"
```

---

### Task 3: Frontend — tratar `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` de verdade

**Files:**
- Modify: `src/features/settings/Connections.tsx`

**Contexto:** hoje (linhas 1230-1239, confirmado por pesquisa) esse evento só mostra um `toast.error` e aborta — `callEdge('meta-embedded-signup-callback', ...)` nunca é chamado nesse ramo. Esse evento garante só `waba_id`, nunca `phone_number_id` (confirmado no macro plano) — é preciso resolver o número de telefone consultando a WABA.

- [x] **Step 1: Ler a região completa do listener (linhas ~1180-1270) e a função `callEdge` usada no fluxo normal**

- [x] **Step 2: Substituir o bloco de abort por uma chamada real**

```typescript
// Bloco D: coexistência garante só waba_id -- resolver o phone_number_id
// consultando a WABA antes de chamar o backend (a Meta não manda o número
// direto nesse evento, diferente do fluxo FINISH normal).
if (lastSignupEvent?.type === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
  const wabaId = pendingData.waba_id
  if (!wabaId) {
    cleanup()
    toast.error('Não foi possível identificar a conta do WhatsApp Business. Tente novamente.')
    return
  }
  setConnecting(true)
  try {
    const result = await callEdge('meta-embedded-signup-callback', {
      code: pendingData.code,
      waba_id: wabaId,
      is_coexistence_signup: true,
    })
    if (result?.error) {
      toast.error(result.error)
    } else {
      toast.success('WhatsApp conectado em modo coexistência -- você continua usando o app do celular normalmente.')
      await refetchInstances()
    }
  } catch (e) {
    toast.error('Falha ao conectar em modo coexistência. Tente novamente.')
  } finally {
    cleanup()
    setConnecting(false)
  }
  return
}
```

Adaptar nomes reais (`pendingData`, `callEdge`, `setConnecting`, `refetchInstances`, `cleanup`) pro que existir de verdade no arquivo — confirmar a assinatura de `callEdge` e como `code` é capturado hoje no fluxo normal (linha ~1266) pra reusar a mesma fonte.

- [x] **Step 3: Backend precisa aceitar `phone_number_id` ausente quando `is_coexistence_signup: true`** — voltar em `meta-embedded-signup-callback/index.ts` (Task 2 já deve estar pronta) e ajustar a validação de campos obrigatórios (linha ~135) pra não exigir `phone_number_id` nesse caso; resolver o `phone_number_id` do lado do backend consultando `GET /{waba_id}/phone_numbers` com o `accessToken` e pegando o único número da WABA (ou o primeiro `CONNECTED`, se houver mais de um — logar aviso se houver ambiguidade).

- [x] **Step 4: `pnpm build`, commit**

```bash
git add src/features/settings/Connections.tsx supabase/functions/meta-embedded-signup-callback/
git commit -m "feat(whatsapp): frontend chama backend de verdade no fluxo de coexistencia (Bloco D)"
```

---

### Task 4: Webhook — echoes (`smb_message_echoes`)

**Files:**
- Modify: `supabase/functions/meta-whatsapp-webhook/index.ts`
- Create: `supabase/functions/meta-whatsapp-webhook/handle-echo.ts`
- Create: `supabase/functions/meta-whatsapp-webhook/handle-echo.test.ts`

**Contexto:** mensagem enviada pelo dono a partir do PRÓPRIO celular (não pela plataforma) chega como `field: 'smb_message_echoes'`. Campos invertidos em relação a `messages` normal: `from` é o número do NEGÓCIO, `to` é o contato. Hoje esse `field` não tem nenhum tratamento — cai no `continue` silencioso (linha ~856, sem `phone_number_id` no payload) ou no branch de descarte de `routeChange` (linha ~638-641).

- [x] **Step 1: Ler o roteamento principal (linhas ~821-856) e `routeChange` (linhas ~629-641) pra confirmar onde interceptar**

- [x] **Step 2: Adicionar interceptação de `smb_message_echoes` no laço principal, ANTES do `continue` que descarta por falta de `phone_number_id`** (o echo deve trazer `value.metadata.phone_number_id` normalmente, igual a `messages` — confirmar contra payload real ou doc oficial antes de assumir)

```typescript
if (change.field === 'smb_message_echoes') {
  const echoPhoneNumberId = change.value?.metadata?.phone_number_id
  if (echoPhoneNumberId) {
    const echoInstance = await resolveInstanceByPhoneNumberId(supabase, echoPhoneNumberId) // reusar a mesma função de resolução já usada no laço principal -- confirmar nome real
    if (echoInstance) {
      await handleMessageEcho(supabase, echoInstance.id, echoInstance.org_id, change.value)
    }
  }
  continue
}
```

- [x] **Step 3: Criar `handle-echo.ts` com `handleMessageEcho`**

```typescript
// Echo de mensagem enviada pelo dono direto do celular (coexistência,
// field='smb_message_echoes'). Campos invertidos: `from` é o número do
// negócio, `to` é o contato -- oposto de `messages` normal. Gravar como
// outbound JÁ ENTREGUE (nunca como pendente, ou o motor de automação tenta
// reenviar e duplica -- mesma armadilha documentada no macro plano,
// referência Chatwoot). Normalizar o telefone do contato pelo MESMO caminho
// de findLead (candidatos DDI/9º dígito) -- normalização própria criaria
// contato gêmeo do que o inbound real vai casar depois.

interface EchoMessage {
  from?: string
  to?: string
  id?: string
  timestamp?: string
  text?: { body?: string }
  type?: string
}

export async function handleMessageEcho(
  supabase: any,
  instanceId: string,
  orgId: string,
  value: { messages?: EchoMessage[] },
): Promise<void> {
  const echoes = value?.messages ?? []
  for (const echo of echoes) {
    const contactPhone = echo.to
    const wamid = echo.id
    if (!contactPhone || !wamid) {
      console.warn('[handle-echo] echo sem `to`/`id` reconhecível -- payload real:', JSON.stringify(echo).slice(0, 300))
      continue
    }

    const lead = await findLead(supabase, contactPhone, orgId)
    if (!lead) {
      // Echo é o PRIMEIRO evento de um contato (dono mandou msg antes do
      // lead escrever) OU é conversa pessoal sem lead correspondente --
      // findLead nunca cria lead (DizPara é CRM de prospecção, não inbox).
      // Descartar silenciosamente é a decisão correta aqui.
      continue
    }

    const body = echo.text?.body ?? (echo.type && echo.type !== 'text' ? `[${echo.type}]` : '')

    const { error } = await supabase.from('whatsapp_messages').insert({
      org_id: orgId,
      instance_id: instanceId,
      lead_id: lead.id,
      phone: contactPhone,
      direction: 'outbound',
      body,
      external_id: wamid,
      status: 'delivered', // já foi entregue pelo próprio WhatsApp do celular
      sent_at: echo.timestamp ? new Date(Number(echo.timestamp) * 1000).toISOString() : new Date().toISOString(),
    })

    // unique violation em external_id = reentrega de webhook, esperado
    if (error && !String(error.message ?? '').includes('duplicate key')) {
      console.error('[handle-echo] falha ao gravar echo:', error.message)
    }
  }
}

// findLead copiada de meta-whatsapp-webhook/index.ts:654-687 (Edge Functions
// self-hosted não importam entre si -- mesmo padrão de proveniência já
// documentado lá).
async function findLead(supabase: any, phone: string, orgId: string): Promise<{ id: string; unsubscribed_whatsapp: boolean } | null> {
  // ... colar o algoritmo EXATO de meta-whatsapp-webhook/index.ts:654-687 --
  // ler o arquivo real antes de copiar, não reescrever de memória.
}
```

`external_id` precisa ter índice único pra o `ON CONFLICT`/dedup funcionar — confirmar se `whatsapp_messages.external_id` já tem constraint única (grep na migration que criou a coluna) antes de assumir que o `duplicate key` vai disparar.

- [x] **Step 4: Teste com fake supabase** — casos: echo casa com lead existente (grava outbound/delivered); echo sem lead correspondente (não grava nada, não erra); echo duplicado (reentrega) não gera erro.

- [x] **Step 5: `deno check`, testes, commit**

```bash
git add supabase/functions/meta-whatsapp-webhook/
git commit -m "feat(whatsapp): trata echo de mensagem enviada pelo celular (Bloco D)"
```

---

### Task 5: Sincronização inicial — disparo + `smb_app_state_sync` (contatos)

**Files:**
- Modify: `supabase/functions/meta-embedded-signup-callback/index.ts` (disparar os 2 syncs, uma vez só, após confirmar coexistência)
- Modify: `supabase/functions/meta-whatsapp-webhook/index.ts` (handler de `smb_app_state_sync`)
- Create: `supabase/functions/meta-whatsapp-webhook/handle-contact-sync.ts`
- Create: `supabase/functions/meta-whatsapp-webhook/handle-contact-sync.test.ts`

**Contexto:** depois do onboarding de coexistência confirmado (`isOnBizApp === true`), disparar UMA VEZ (nunca mais que isso, tem prazo de 24h) os 2 syncs iniciais via `POST /{phone_number_id}/smb_app_data`.

- [x] **Step 1: Adicionar o disparo em `meta-embedded-signup-callback/index.ts`, logo depois de persistir `is_on_biz_app=true` (Task 2)**

```typescript
if (isOnBizApp === true && !isReconnect) {
  // Dispara UMA VEZ só -- reconexão (isReconnect=true) nunca redispara,
  // já que cada sync só pode ser pedido uma vez dentro de 24h (macro plano).
  await triggerInitialSync(supabase, instanceId, orgId, phone_number_id, accessToken)
}
```

```typescript
async function triggerInitialSync(
  supabase: any,
  instanceId: string,
  orgId: string,
  phoneNumberId: string,
  accessToken: string,
): Promise<void> {
  const syncs: Array<{ sync_type: 'smb_app_state_sync' | 'history' }> = [
    { sync_type: 'smb_app_state_sync' },
    { sync_type: 'history' },
  ]
  for (const { sync_type } of syncs) {
    const { error: insertErr } = await supabase.from('whatsapp_history_sync_log').insert({
      instance_id: instanceId, org_id: orgId, sync_type, phase: 0, status: 'in_progress',
    })
    if (insertErr) {
      console.error(`[triggerInitialSync] falha ao registrar log de ${sync_type}:`, insertErr.message)
      continue
    }
    try {
      const res = await fetch(`${GRAPH_BASE}/${encodeURIComponent(phoneNumberId)}/smb_app_data`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ messaging_product: 'whatsapp', sync_type }),
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) {
        const errBody = await res.text()
        await supabase.from('whatsapp_history_sync_log')
          .update({ status: 'failed', error_message: errBody.slice(0, 500) })
          .eq('instance_id', instanceId).eq('sync_type', sync_type).eq('phase', 0)
      }
    } catch (e) {
      await supabase.from('whatsapp_history_sync_log')
        .update({ status: 'failed', error_message: String(e).slice(0, 500) })
        .eq('instance_id', instanceId).eq('sync_type', sync_type).eq('phase', 0)
    }
  }
}
```

- [x] **Step 2: Handler de `smb_app_state_sync` — interceptar no laço principal do webhook (mesma região da Task 4)**

```typescript
if (change.field === 'smb_app_state_sync') {
  const syncPhoneNumberId = change.value?.metadata?.phone_number_id
  if (syncPhoneNumberId) {
    const syncInstance = await resolveInstanceByPhoneNumberId(supabase, syncPhoneNumberId)
    if (syncInstance) {
      await handleContactSync(supabase, syncInstance.id, syncInstance.org_id, change.value)
    }
  }
  continue
}
```

- [x] **Step 3: Criar `handle-contact-sync.ts`**

```typescript
// smb_app_state_sync: contatos da agenda do celular. state_sync[] com
// type='contact' e action='add'/'remove'. NÃO cria lead nenhum (decisão do
// macro plano -- CRM de prospecção, não inbox); só tenta casar contra lead
// já existente pra registro informativo em whatsapp_synced_contacts, e
// marca `removed_at` em vez de apagar quando a Meta manda action='remove'.

interface ContactStateSyncItem {
  action?: 'add' | 'remove'
  contact?: { phone_number?: string }
  type?: string
}

export async function handleContactSync(
  supabase: any,
  instanceId: string,
  orgId: string,
  value: { state_sync?: ContactStateSyncItem[] },
): Promise<void> {
  const items = (value?.state_sync ?? []).filter((i) => i.type === 'contact')
  for (const item of items) {
    const phone = item.contact?.phone_number
    if (!phone) continue

    if (item.action === 'remove') {
      const { error } = await supabase.from('whatsapp_synced_contacts')
        .update({ removed_at: new Date().toISOString() })
        .eq('instance_id', instanceId).eq('phone', phone)
      if (error) console.error('[handle-contact-sync] falha ao marcar contato removido:', error.message)
      continue
    }

    // action === 'add' (ou ausente -- tratar como add por padrão)
    const lead = await findLead(supabase, phone, orgId) // mesma cópia de findLead da Task 4
    const { error } = await supabase.from('whatsapp_synced_contacts').upsert({
      instance_id: instanceId,
      org_id: orgId,
      phone,
      matched_lead_id: lead?.id ?? null,
      removed_at: null,
      synced_at: new Date().toISOString(),
    }, { onConflict: 'instance_id,phone' })
    if (error) console.error('[handle-contact-sync] falha ao gravar contato sincronizado:', error.message)
  }
}
```

- [x] **Step 4: Teste com fake supabase** — add com lead casado grava `matched_lead_id`; add sem lead grava `matched_lead_id: null`; remove marca `removed_at` sem apagar a linha.

- [x] **Step 5: `deno check`, testes, commit**

```bash
git add supabase/functions/meta-embedded-signup-callback/ supabase/functions/meta-whatsapp-webhook/
git commit -m "feat(whatsapp): dispara sync inicial e trata smb_app_state_sync (Bloco D)"
```

---

### Task 6: Sincronização de histórico (`history`)

**Files:**
- Modify: `supabase/functions/meta-whatsapp-webhook/index.ts` (roteamento)
- Create: `supabase/functions/meta-whatsapp-webhook/handle-history-sync.ts`
- Create: `supabase/functions/meta-whatsapp-webhook/handle-history-sync.test.ts`

**Contexto (armadilhas já documentadas no macro plano, tratar com cuidado):** chega assíncrono em 3 fases (0: dia 0-1; 1: dia 1-90; 2: dia 90-180), múltiplos chunks com `chunk_order`/`progress`. **Dois formatos de payload coexistem**: `value.messages[]` achatado e `value.history[].threads[].messages[]` aninhado, onde `thread.id` é o número de telefone. Mídia de histórico **não é baixável** (só metadados) — gravar placeholder, nunca tentar baixar. `sent_at` deve ser o timestamp ORIGINAL (retroativo), nunca `now()`.

- [x] **Step 1: Interceptar `field === 'history'` no laço principal (mesma região das Tasks 4/5)**

```typescript
if (change.field === 'history') {
  const histPhoneNumberId = change.value?.metadata?.phone_number_id
  if (histPhoneNumberId) {
    const histInstance = await resolveInstanceByPhoneNumberId(supabase, histPhoneNumberId)
    if (histInstance) {
      await handleHistorySync(supabase, histInstance.id, histInstance.org_id, change.value)
    }
  }
  continue
}
```

- [x] **Step 2: Criar `handle-history-sync.ts`, tolerante aos 2 formatos de payload**

```typescript
// history: sincronização de histórico de mensagem (coexistência). Chega em
// 3 fases (0/1/2) e múltiplos chunks. Dois formatos de payload coexistem na
// API da Meta -- tratar os dois: achatado (value.messages[]) e aninhado
// (value.history[].threads[].messages[], onde thread.id é o telefone).
// Mídia de histórico NUNCA é baixável (só metadados) -- gravar placeholder.
// sent_at é sempre o timestamp ORIGINAL da mensagem, nunca now().

interface HistoryMessage {
  id?: string
  from?: string
  to?: string
  timestamp?: string
  text?: { body?: string }
  type?: string
  history_context?: { from_me?: boolean }
}

interface HistoryThread {
  id?: string // telefone
  messages?: HistoryMessage[]
}

interface HistoryValue {
  metadata?: { phone_number_id?: string; display_phone_number?: string }
  messages?: HistoryMessage[]
  history?: Array<{ threads?: HistoryThread[]; phase?: number; chunk_order?: number; progress?: number; errors?: unknown[] }>
}

export async function handleHistorySync(
  supabase: any,
  instanceId: string,
  orgId: string,
  value: HistoryValue,
): Promise<void> {
  const businessPhone = value?.metadata?.display_phone_number

  // Formato aninhado (value.history[].threads[].messages[])
  for (const block of value?.history ?? []) {
    if (block.errors && block.errors.length > 0) {
      console.error('[handle-history-sync] Meta reportou erro no sync:', JSON.stringify(block.errors).slice(0, 500))
      await supabase.from('whatsapp_history_sync_log')
        .update({ status: 'failed', error_message: JSON.stringify(block.errors).slice(0, 500) })
        .eq('instance_id', instanceId).eq('sync_type', 'history').eq('phase', block.phase ?? 0)
      continue
    }
    for (const thread of block.threads ?? []) {
      const contactPhone = thread.id
      if (!contactPhone) continue
      for (const msg of thread.messages ?? []) {
        await persistHistoryMessage(supabase, instanceId, orgId, contactPhone, businessPhone, msg)
      }
    }
    if (block.phase !== undefined) {
      await supabase.from('whatsapp_history_sync_log').upsert({
        instance_id: instanceId, org_id: orgId, sync_type: 'history', phase: block.phase,
        status: (block.progress ?? 0) >= 100 ? 'completed' : 'in_progress',
        progress: block.progress ?? 0, chunk_order: block.chunk_order ?? null,
        completed_at: (block.progress ?? 0) >= 100 ? new Date().toISOString() : null,
      }, { onConflict: 'instance_id,sync_type,phase' })
    }
  }

  // Formato achatado (value.messages[]) -- usado quando não há blocos de fase
  for (const msg of value?.messages ?? []) {
    const contactPhone = msg.history_context?.from_me ? msg.to : msg.from
    if (!contactPhone) continue
    await persistHistoryMessage(supabase, instanceId, orgId, contactPhone, businessPhone, msg)
  }
}

async function persistHistoryMessage(
  supabase: any,
  instanceId: string,
  orgId: string,
  contactPhone: string,
  businessPhone: string | undefined,
  msg: HistoryMessage,
): Promise<void> {
  const wamid = msg.id
  if (!wamid) return

  const lead = await findLead(supabase, contactPhone, orgId) // mesma cópia das Tasks 4/5
  if (!lead) return // descartar histórico sem lead correspondente (decisão do macro plano)

  const direction = msg.history_context?.from_me === true || (businessPhone && msg.from === businessPhone)
    ? 'outbound' : 'inbound'

  const isMedia = msg.type && msg.type !== 'text'
  const body = isMedia ? `[${msg.type} do histórico -- mídia não disponível]` : (msg.text?.body ?? '')

  const sentAt = msg.timestamp ? new Date(Number(msg.timestamp) * 1000).toISOString() : new Date().toISOString()

  const { error } = await supabase.from('whatsapp_messages').insert({
    org_id: orgId, instance_id: instanceId, lead_id: lead.id, phone: contactPhone,
    direction, body, external_id: wamid, status: 'delivered', sent_at: sentAt,
  })

  if (error && !String(error.message ?? '').includes('duplicate key')) {
    console.error('[handle-history-sync] falha ao gravar mensagem de histórico:', error.message)
  }
}

// findLead copiada de meta-whatsapp-webhook/index.ts:654-687 -- ler o
// arquivo real antes de copiar.
```

- [x] **Step 3: Teste com fake supabase** — formato aninhado com thread casando lead grava inbound/outbound corretos; formato achatado idem; mídia grava placeholder, nunca tenta baixar; `sent_at` retroativo preservado; bloco com `errors` marca `whatsapp_history_sync_log.status='failed'`; progresso 100% marca `completed`.

- [x] **Step 4: `deno check`, testes, commit**

```bash
git add supabase/functions/meta-whatsapp-webhook/
git commit -m "feat(whatsapp): trata sincronizacao de historico, 2 formatos de payload (Bloco D)"
```

---

### Task 7: UI — limitações da coexistência + progresso de sync

**Files:**
- Modify: `src/features/settings/Connections.tsx`

**Contexto:** comunicar ANTES de confirmar a conexão: throughput fixo de 20 msg/s, grupos não sincronizam, mensagens temporárias/"ver uma vez"/listas de transmissão/localização ao vivo desativadas nos chats 1:1, WhatsApp Windows/WearOS desconectam. Mostrar progresso de importação de histórico depois.

- [x] **Step 1: Ler o componente de card de conexão Meta já existente (deve ter sido tocado nos Blocos 0/E)**

- [x] **Step 2: Adicionar aviso de limitações antes do botão de conectar via coexistência** (texto simples, sem necessidade de componente novo — reusar padrão de aviso/alerta já usado em outro ponto do arquivo)

```tsx
<p className="text-xs text-muted-foreground mt-2">
  Ao conectar em modo coexistência: limite de 20 mensagens/segundo, grupos não sincronizam,
  mensagens temporárias e "ver uma vez" ficam desativadas nas conversas individuais,
  e o WhatsApp para Windows/WearOS será desconectado desse número.
</p>
```

- [x] **Step 3: Se a instância tiver `is_on_biz_app=true`, mostrar selo "Também ativo no app do celular" + progresso de sincronização** (consultar `whatsapp_history_sync_log` pra essa instância, mostrar `progress`/`status` de cada `sync_type`)

- [x] **Step 4: `pnpm build`, commit**

```bash
git add src/features/settings/Connections.tsx
git commit -m "feat(whatsapp): avisos de limitacao e progresso de sync da coexistencia (Bloco D)"
```

---

### Task 8: Deploy em produção e verificação (parcial — sem número dedicado)

> **PARAR aqui e pedir confirmação explícita do usuário antes de prosseguir.** Só prosseguir após "pode"/"sim"/equivalente nesta conversa.

- [x] **Step 1: Aguardar confirmação explícita do usuário**

- [x] **Step 2: Aplicar a migration 523 em produção**

- [x] **Step 3: Deploy de `meta-embedded-signup-callback` e `meta-whatsapp-webhook` (+ todos os `_shared/` e módulos novos `handle-echo.ts`/`handle-contact-sync.ts`/`handle-history-sync.ts`) via script Python/paramiko**

- [x] **Step 4: Boot-health-check (esperado: nunca 500)**

- [x] **Step 5: Deploy do frontend, verificado por string literal real no chunk publicado**

- [x] **Step 6: Verificação estática/automatizada (o que É possível sem número dedicado)**: suíte completa de testes passando, `deno check` sem regressão, confirmar que o fluxo Cloud-API-puro (sem coexistência) continua idêntico (regressão) — testar reconectando a instância Meta já existente na org "DizPara Admin" e confirmar que `is_on_biz_app` fica `false` e o `/register` continua acontecendo normalmente pra ela.

- [x] **Step 7: Documentar explicitamente o que fica pendente de teste ao vivo**: fluxo completo de coexistência ponta a ponta (popup → onboarding → sync de contatos → sync de histórico → echo de mensagem enviada pelo celular) exige um número de telefone real já ativo no WhatsApp Business App — mesma limitação já documentada no Bloco 0. Atualizar `~/.claude/plans/eventual-toasting-diffie.md` (Bloco D) e este plano com STATUS: CONCLUÍDO (código) / PENDENTE (teste E2E real), sendo honesto sobre a diferença.

- [x] **Step 8: Atualizar CLAUDE.md se algum comportamento novo precisar ficar registrado**

- [x] **Step 9: Commit final**

```bash
git add -A
git commit -m "docs: marca Bloco D (coexistencia) como concluido -- codigo, teste E2E real pendente"
```

---

## Notas para quem for executar

- Mesmo padrão de disciplina das tasks anteriores: `deno check` contra baseline, suíte completa, revisão de spec-compliance + qualidade/segurança (`security-reviewer` pras Tasks 2, 4, 5, 6 — tocam autenticação/validação de webhook público e dado de terceiro; `typescript-reviewer` pra Task 7).
- **Toda vez que um handler novo (`handle-echo.ts`, `handle-contact-sync.ts`, `handle-history-sync.ts`) usar `findLead`, copiar o algoritmo EXATO lendo `meta-whatsapp-webhook/index.ts:654-687` no momento da implementação — não reescrever de memória, o texto deste plano é só um esqueleto.**
- Payloads de `smb_message_echoes`/`smb_app_state_sync`/`history` são incerteza real (nunca vistos ao vivo neste projeto) — todo acesso a campo deve ser defensivo (optional chaining), e cada handler deve logar o payload cru na primeira execução real em produção pra permitir ajuste rápido se a forma não bater.
- Idioma: português brasileiro em código, comentários e commits. Atribuição: `Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>`.
- Task 8 é a única com deploy real e exige confirmação explícita — não pular essa pausa.
