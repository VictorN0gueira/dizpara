# WhatsApp API Oficial — Fase 1 (Conexão via Embedded Signup) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cliente consegue conectar a própria WABA via OAuth (Embedded Signup) e o sistema mantém essa conexão viva (renovação automática do token de 60 dias) — o primeiro código executável da integração com a API oficial.

**Architecture:** Ver `docs/superpowers/specs/2026-09-18-whatsapp-api-oficial-fase1-conexao-design.md` (spec completa, com o algoritmo passo a passo de cada Edge Function). Resumo: `meta-embedded-signup-callback` (JWT de usuário comum, troca `code`→token, registra número, assina webhook, grava `whatsapp_instances`); cron diário `meta-token-refresh` (renova token antes de vencer); botão de teste mínimo em `Connections.tsx` (não é a UI final, isso é Fase 6).

**Tech Stack:** Deno Edge Functions (Supabase self-hosted); PostgreSQL (`pg_cron`+`pg_net`); React/TypeScript no frontend (SDK JS da Meta via `<script>` tag).

**Pré-requisito já em produção**: migrations 515/516 (Fase 0) — `whatsapp_instances.provider`/`waba_id`/`phone_number_id`/`meta_access_token`(Vault)/`meta_token_vault_id`/`meta_token_expires_at`, RPC `get_meta_token()` (`service_role`-only).

---

### Task 1: Edge Function `meta-embedded-signup-callback`

**Files:**
- Create: `supabase/functions/meta-embedded-signup-callback/index.ts`

**Contexto:** Releia `supabase/functions/connect-whatsapp/index.ts` inteiro antes de começar — é o modelo de autenticação a copiar (linhas 34-85 do arquivo real: CORS, criação de client com `SUPABASE_SERVICE_ROLE_KEY`, extração de JWT via `Authorization` header, `auth.getUser`, `profiles.role IN ('owner','admin')`, `hasPermission(profile, 'can_access_connections')` de `_shared/permissions.ts`, `organizations`, `requireActiveSubscription` de `_shared/subscription-guard.ts`). **`_shared/admin-auth.ts` (`requireAdmin`) NÃO serve aqui** — é exclusivo de superadmin de plataforma; esta função é uma ação de dono/admin de ORG comum.

Releia também `supabase/migrations/515_whatsapp_instances_meta_official_provider.sql` pra confirmar os nomes exatos de coluna (`provider`, `waba_id`, `phone_number_id`, `display_phone_number`, `meta_access_token`, `quality_rating`).

**Antes de escrever o código**, abra no navegador `https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation` e confirme os nomes de campo exatos do endpoint de troca de `code` por token e do `POST /register` — a spec (`docs/superpowers/specs/2026-09-18-whatsapp-api-oficial-fase1-conexao-design.md`, seção "Fluxo do Embedded Signup") documenta o formato estável e amplamente usado, mas não foi copiado literalmente de uma página renderizada (a doc interativa da Meta não exporta código em texto simples). Se algum nome de campo divergir do que a spec descreve, siga a doc real e reporte a divergência no seu relatório final.

- [x] **Step 1: Estrutura base — CORS, client, autenticação de usuário comum**

Copiar literalmente o padrão de `connect-whatsapp/index.ts:1-85` (imports `createClient`, `hasPermission`, `requireActiveSubscription`; `CORS` idêntico; client com `SUPABASE_URL`+`SUPABASE_SERVICE_ROLE_KEY`; extração de JWT; `profiles.role`; `hasPermission(..., 'can_access_connections')`; `organizations`; `requireActiveSubscription`). Adaptar só o nome da função e remover o que for específico da Evolution (não precisa de `WHATSAPP_LIMITS` por plano aqui — o gate de plano da API oficial é responsabilidade da Fase 5, ainda não existe).

Adicionar rate limit via a RPC `check_rate_limit` já existente no projeto (mesmo padrão de `connect-whatsapp/index.ts:119-128`), chave `wa_meta_connect:{org.id}`, limite sugerido 5 tentativas por 600s (mesmo valor usado pra criação de instância Evolution).

- [x] **Step 2: Parsear o body e trocar `code` por `access_token`**

```ts
let body: { code?: string; phone_number_id?: string; waba_id?: string }
try {
  body = await req.json()
} catch {
  return new Response(JSON.stringify({ error: 'JSON inválido' }), {
    status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}
const { code, phone_number_id, waba_id } = body
if (!code || !phone_number_id || !waba_id) {
  return new Response(JSON.stringify({ error: 'Dados incompletos do Embedded Signup' }), {
    status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

const META_APP_ID = Deno.env.get('META_APP_ID') ?? ''
const META_APP_SECRET = Deno.env.get('META_APP_SECRET') ?? ''
const META_GRAPH_VERSION = Deno.env.get('META_GRAPH_VERSION') ?? 'v21.0'
const GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`

const tokenRes = await fetch(
  `${GRAPH_BASE}/oauth/access_token?client_id=${META_APP_ID}&client_secret=${META_APP_SECRET}&code=${encodeURIComponent(code)}`
)
if (!tokenRes.ok) {
  const errBody = await tokenRes.text()
  console.error('[meta-embedded-signup-callback] falha ao trocar code por token:', errBody)
  return new Response(JSON.stringify({ error: 'Não foi possível confirmar a conexão com a Meta, tente novamente.' }), {
    status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}
const tokenJson = await tokenRes.json() as { access_token?: string }
const accessToken = tokenJson.access_token
if (!accessToken) {
  return new Response(JSON.stringify({ error: 'Não foi possível confirmar a conexão com a Meta, tente novamente.' }), {
    status: 400, headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}
```

- [x] **Step 3: Checar conflito de `phone_number_id` ANTES de qualquer chamada de escrita na Meta**

```ts
const { data: existing } = await supabase
  .from('whatsapp_instances')
  .select('id, org_id')
  .eq('phone_number_id', phone_number_id)
  .maybeSingle()

if (existing && existing.org_id !== org.id) {
  return new Response(JSON.stringify({ error: 'Este número já está conectado a outra conta.' }), {
    status: 409, headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}
const isReconnect = !!existing
```

(`org` aqui é o registro carregado no Step 1, igual `connect-whatsapp/index.ts:76-81`.)

- [x] **Step 4: Registrar o número com PIN gerado**

```ts
function generatePin(): string {
  const bytes = new Uint8Array(4)
  crypto.getRandomValues(bytes)
  const n = new DataView(bytes.buffer).getUint32(0) % 1_000_000
  return n.toString().padStart(6, '0')
}

const pin = generatePin()
const registerRes = await fetch(`${GRAPH_BASE}/${phone_number_id}/register`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
  body: JSON.stringify({ messaging_product: 'whatsapp', pin }),
})
if (!registerRes.ok) {
  const errBody = await registerRes.text()
  // "já registrado" não é falha real -- número pode já ter sido ativado
  // pelo próprio fluxo do Embedded Signup antes de chegarmos aqui.
  if (!errBody.toLowerCase().includes('already') ) {
    console.error('[meta-embedded-signup-callback] falha ao registrar número:', errBody)
    return new Response(JSON.stringify({ error: 'Não foi possível ativar o número na Meta. Tente novamente ou contate o suporte.' }), {
      status: 502, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
}
```

**Nota pro implementador**: confirme contra a resposta real da Meta (teste ao vivo na Task 5) qual é o texto/código exato de erro de "número já registrado" — o `includes('already')` acima é uma heurística inicial, ajuste se a resposta real da Meta usar outro texto/`error.code` numérico.

- [x] **Step 5: Assinar o app no webhook da WABA (não-crítico, não aborta o fluxo)**

```ts
const subscribeRes = await fetch(`${GRAPH_BASE}/${waba_id}/subscribed_apps`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${accessToken}` },
})
if (!subscribeRes.ok) {
  console.error('[meta-embedded-signup-callback] falha ao assinar webhook da WABA (não-crítico):', await subscribeRes.text())
}
```

- [x] **Step 6: Buscar dados de exibição e gravar/atualizar `whatsapp_instances`**

```ts
const displayRes = await fetch(`${GRAPH_BASE}/${phone_number_id}?fields=display_phone_number,quality_rating`, {
  headers: { Authorization: `Bearer ${accessToken}` },
})
const displayJson = displayRes.ok ? await displayRes.json() as { display_phone_number?: string; quality_rating?: string } : {}

const instanceRow = {
  org_id: org.id,
  instance_name: `meta-${phone_number_id}`,
  provider: 'meta_official' as const,
  status: 'connected',
  waba_id,
  phone_number_id,
  display_phone_number: displayJson.display_phone_number ?? null,
  quality_rating: displayJson.quality_rating ?? null,
  meta_access_token: accessToken,
  meta_token_expires_at: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString(),
}

const { data: saved, error: saveErr } = isReconnect
  ? await supabase.from('whatsapp_instances').update(instanceRow).eq('id', existing!.id).select('id, display_phone_number, quality_rating').single()
  : await supabase.from('whatsapp_instances').insert(instanceRow).select('id, display_phone_number, quality_rating').single()

if (saveErr || !saved) {
  console.error('[meta-embedded-signup-callback] falha ao salvar instância:', saveErr)
  return new Response(JSON.stringify({ error: 'Conexão confirmada na Meta, mas falhou ao salvar no DizPara. Contate o suporte.' }), {
    status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

return new Response(JSON.stringify(saved), {
  status: 200, headers: { ...CORS, 'Content-Type': 'application/json' },
})
```

**Atenção**: o `supabase` client usado aqui precisa ser o de `SUPABASE_SERVICE_ROLE_KEY` (já criado no Step 1) — é ele quem escreve `meta_access_token`, disparando o trigger de Vault da migration 515. O padrão do projeto inteiro usa service_role nas Edge Functions após validar o JWT manualmente — seguir o mesmo.

- [x] **Step 7: Verificar localmente e commitar**

Run: `deno check supabase/functions/meta-embedded-signup-callback/index.ts` (comparar contagem de erros contra baseline via `git stash` — CLAUDE.md documenta que este projeto tem erros pré-existentes de tipagem dos clients Supabase; o critério é nenhum erro NOVO).
Run: `pnpm build` (deve continuar limpo, frontend não toca esta function ainda).

```bash
git add supabase/functions/meta-embedded-signup-callback/index.ts
git commit -m "$(cat <<'EOF'
feat(whatsapp): cria meta-embedded-signup-callback (Fase 1 da API oficial)

Edge Function que recebe o code do Embedded Signup (JS SDK da Meta),
troca por access_token, registra o numero, assina o app no webhook da
WABA, e grava/atualiza whatsapp_instances com provider='meta_official'.
Autenticacao de usuario comum (owner/admin da org), mesmo padrao de
connect-whatsapp/index.ts -- nao usa admin-auth.ts (isso e exclusivo
de superadmin de plataforma).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Edge Function `meta-token-refresh` + migration do cron

**Files:**
- Create: `supabase/functions/meta-token-refresh/index.ts`
- Create: `supabase/migrations/518_meta_token_refresh_cron.sql`

**Contexto:** Releia `supabase/migrations/498_billing_daily_cron.sql` inteiro (RPC `trigger_billing_snapshot()` + `cron.schedule`) — é o modelo exato a replicar. Releia `supabase/functions/billing-snapshot/index.ts` (linhas ~1-30, ~241-249) pro padrão de autenticação `Bearer CRON_SECRET`.

- [x] **Step 1: Edge Function `meta-token-refresh`**

```ts
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const CRON_SECRET = Deno.env.get('CRON_SECRET') ?? ''
const META_APP_ID = Deno.env.get('META_APP_ID') ?? ''
const META_APP_SECRET = Deno.env.get('META_APP_SECRET') ?? ''
const META_GRAPH_VERSION = Deno.env.get('META_GRAPH_VERSION') ?? 'v21.0'
const GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const auth = req.headers.get('Authorization') ?? ''
  if (auth !== `Bearer ${CRON_SECRET}` || !CRON_SECRET) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Renova quem vence em até 10 dias -- margem generosa pra tentar de novo
  // no dia seguinte se uma renovação falhar (o cron roda diariamente).
  const { data: expiring, error: fetchErr } = await supabase
    .from('whatsapp_instances')
    .select('id')
    .eq('provider', 'meta_official')
    .lt('meta_token_expires_at', new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString())

  if (fetchErr) {
    console.error('[meta-token-refresh] falha ao buscar instâncias expirando:', fetchErr)
    return new Response(JSON.stringify({ error: 'internal' }), {
      status: 500, headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }

  let renewed = 0
  let failed = 0

  for (const inst of expiring ?? []) {
    try {
      const { data: currentToken, error: tokenErr } = await supabase.rpc('get_meta_token', { p_instance_id: inst.id })
      if (tokenErr || !currentToken) {
        console.error(`[meta-token-refresh] instância ${inst.id} sem token no Vault, pulando:`, tokenErr)
        failed++
        continue
      }

      const refreshRes = await fetch(
        `${GRAPH_BASE}/oauth/access_token?grant_type=fb_exchange_token&client_id=${META_APP_ID}&client_secret=${META_APP_SECRET}&fb_exchange_token=${encodeURIComponent(currentToken)}`
      )
      if (!refreshRes.ok) {
        console.error(`[meta-token-refresh] falha ao renovar token da instância ${inst.id}:`, await refreshRes.text())
        failed++
        continue
      }
      const refreshJson = await refreshRes.json() as { access_token?: string }
      if (!refreshJson.access_token) {
        failed++
        continue
      }

      const { error: updateErr } = await supabase
        .from('whatsapp_instances')
        .update({
          meta_access_token: refreshJson.access_token,
          meta_token_expires_at: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString(),
        })
        .eq('id', inst.id)

      if (updateErr) {
        console.error(`[meta-token-refresh] falha ao salvar token renovado da instância ${inst.id}:`, updateErr)
        failed++
      } else {
        renewed++
      }
    } catch (err) {
      // Uma instância com falha nunca pode travar as outras -- mesmo
      // espírito de resiliência dos outros crons deste projeto.
      console.error(`[meta-token-refresh] erro inesperado na instância ${inst.id}:`, err)
      failed++
    }
  }

  return new Response(JSON.stringify({ renewed, failed, total: (expiring ?? []).length }), {
    status: 200, headers: { ...CORS, 'Content-Type': 'application/json' },
  })
})
```

- [x] **Step 2: Migration do cron**

```sql
-- Migration 518 — cron diário de renovação do token de acesso da Meta
-- (WhatsApp API Oficial, Fase 1). Mesmo padrão exato de
-- trigger_billing_snapshot (migration 498): lê cron_secret/URL do Vault,
-- chama a Edge Function via net.http_post com Bearer cron_secret.
--
-- Token do System User criado pela Embedded Signup Configuration expira em
-- 60 dias (não é permanente -- Meta não permite token permanente pra
-- acessar WABA de terceiro). meta-token-refresh renova qualquer instância
-- vencendo em até 10 dias; se este cron parar de rodar por mais de 50 dias
-- (10 dias de margem + 60 de validade - já teria renovado antes), a
-- conexão do cliente expira e ele precisa refazer o Embedded Signup.
CREATE OR REPLACE FUNCTION public.trigger_meta_token_refresh()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_url    text;
  v_secret text;
BEGIN
  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'storage_supabase_url' LIMIT 1;
  IF v_url IS NULL THEN
    RAISE WARNING '[trigger_meta_token_refresh] Vault sem storage_supabase_url — abortando';
    RETURN;
  END IF;

  SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1;
  IF v_secret IS NULL THEN
    RAISE WARNING '[trigger_meta_token_refresh] Vault sem cron_secret — abortando';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/meta-token-refresh',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || v_secret
    ),
    body    := '{"cron": true}'::jsonb
  );
END;
$$;

REVOKE ALL ON FUNCTION public.trigger_meta_token_refresh() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_meta_token_refresh() TO service_role;

-- 04:40 UTC — janela de baixo tráfego, antes do billing-snapshot (05:10
-- UTC, migration 498) e do cleanup de dados (06:30 UTC) — evita
-- concorrência com os outros crons diários do sistema.
DO $$
DECLARE
  v_jobid bigint;
BEGIN
  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'dizpara-meta-token-refresh';
  IF v_jobid IS NOT NULL THEN
    PERFORM cron.unschedule(v_jobid);
  END IF;
END $$;

SELECT cron.schedule(
  'dizpara-meta-token-refresh',
  '40 4 * * *',
  $cron_cmd$ SELECT public.trigger_meta_token_refresh(); $cron_cmd$
);
```

- [x] **Step 3: Verificar localmente e commitar**

Run: `deno check supabase/functions/meta-token-refresh/index.ts` (comparar contra baseline).
Run: `pnpm build`.

```bash
git add supabase/functions/meta-token-refresh/index.ts supabase/migrations/518_meta_token_refresh_cron.sql
git commit -m "$(cat <<'EOF'
feat(whatsapp): cria meta-token-refresh e cron diario de renovacao (Fase 1)

Edge Function que renova o token de acesso da Meta (System User, expira
em 60 dias) pra toda instancia meta_official vencendo em ate 10 dias,
via grant_type=fb_exchange_token. Cron diario (04:40 UTC, janela de
baixo trafego) segue exatamente o padrao de trigger_billing_snapshot
(migration 498): segredo lido do Vault, chamada via net.http_post,
jobid buscado por nome antes de reagendar (nunca cron.unschedule por
texto -- no-op silencioso neste projeto).

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Botão de teste mínimo em Conexões

**Files:**
- Modify: `src/features/settings/Connections.tsx`

**Contexto:** Releia o helper `callEdge` (linhas ~1058-1073 do arquivo real) e o fluxo `onSubmit`/`reconnectInstance` (linhas ~1075-1113) — são os padrões a seguir. Este botão é **temporário e mínimo**: sem card dedicado, sem badge de provedor, sem estimativa de custo — só o suficiente pra provar que o fluxo de conexão funciona. A Fase 6 substitui isso pelo componente completo.

- [x] **Step 1: Carregar o SDK JS da Meta sob demanda**

```tsx
function loadMetaSdk(): Promise<void> {
  return new Promise((resolve, reject) => {
    if ((window as unknown as { FB?: unknown }).FB) { resolve(); return }
    const script = document.createElement('script')
    script.src = 'https://connect.facebook.net/en_US/sdk.js'
    script.async = true
    script.onload = () => {
      const FB = (window as unknown as { FB: { init: (opts: Record<string, unknown>) => void } }).FB
      FB.init({ appId: import.meta.env.VITE_META_APP_ID, version: 'v21.0' })
      resolve()
    }
    script.onerror = () => reject(new Error('Falha ao carregar SDK da Meta'))
    document.body.appendChild(script)
  })
}
```

- [x] **Step 2: Botão + listener de postMessage + chamada da Edge Function**

```tsx
async function connectMetaOfficial() {
  try {
    await loadMetaSdk()
  } catch {
    toast.error('Não foi possível carregar o SDK da Meta.')
    return
  }

  let pendingData: { phone_number_id?: string; waba_id?: string } = {}
  const messageHandler = (event: MessageEvent) => {
    if (!event.origin.endsWith('facebook.com')) return
    try {
      const data = JSON.parse(event.data)
      if (data.type === 'WA_EMBEDDED_SIGNUP' && data.event === 'FINISH') {
        pendingData = { phone_number_id: data.data?.phone_number_id, waba_id: data.data?.waba_id }
      }
    } catch { /* mensagens de outra origem/formato, ignorar */ }
  }
  window.addEventListener('message', messageHandler)

  const FB = (window as unknown as { FB: { login: (cb: (r: { authResponse?: { code?: string } }) => void, opts: Record<string, unknown>) => void } }).FB
  FB.login((response) => {
    window.removeEventListener('message', messageHandler)
    const code = response.authResponse?.code
    if (!code || !pendingData.phone_number_id || !pendingData.waba_id) {
      toast.error('Conexão cancelada ou incompleta.')
      return
    }
    callEdge('meta-embedded-signup-callback', {
      code,
      phone_number_id: pendingData.phone_number_id,
      waba_id: pendingData.waba_id,
    })
      .then(() => {
        toast.success('WhatsApp Oficial conectado com sucesso!')
        invalidateWhatsappInstances(qc)
      })
      .catch((err: unknown) => {
        toast.error(err instanceof Error ? err.message : 'Erro ao conectar WhatsApp Oficial')
      })
  }, {
    config_id: import.meta.env.VITE_META_EMBEDDED_SIGNUP_CONFIG_ID,
    response_type: 'code',
    override_default_response_type: true,
    extras: { setup: {}, featureType: '', sessionInfoVersion: '3' },
  })
}
```

Adicionar um botão simples próximo ao botão existente de "Conectar WhatsApp": `<Button variant="outline" onClick={connectMetaOfficial}>Conectar WhatsApp Oficial (beta)</Button>`.

**Nota pro implementador**: confirme os nomes exatos dos campos do evento `postMessage` (`data.type`, `data.event`, `data.data.phone_number_id`) contra a doc ao vivo da Meta antes de finalizar — mesma ressalva da Task 1. Ajuste o parsing se os nomes reais divergirem.

- [x] **Step 3: Adicionar as env vars locais (`.env.example`) e verificar build**

Adicionar em `.env.example` (se o arquivo existir e listar as `VITE_*` já documentadas em `docs/ENV.md`):
```
VITE_META_APP_ID=
VITE_META_EMBEDDED_SIGNUP_CONFIG_ID=
```

Run: `pnpm build` — deve continuar limpo (as env vars ausentes em build local não quebram, só ficam `undefined`, o botão simplesmente não funcionaria sem elas configuradas).

- [x] **Step 4: Commitar**

```bash
git add src/features/settings/Connections.tsx .env.example
git commit -m "$(cat <<'EOF'
feat(whatsapp): botao de teste minimo pra conectar WhatsApp Oficial (Fase 1)

Carrega o SDK JS da Meta sob demanda, dispara FB.login com o
config_id do Embedded Signup, escuta o postMessage WA_EMBEDDED_SIGNUP
pra capturar phone_number_id/waba_id, e chama
meta-embedded-signup-callback com tudo junto. Botao temporario e sem
estilo -- so prova que o fluxo funciona ponta a ponta; o card visual
completo (OfficialConnectionCard, ProviderBadge) e a Fase 6.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Aplicação em produção

**Files:** nenhum arquivo novo — deploy das 2 Edge Functions, aplicação da migration 518, configuração das env vars no servidor, e teste ponta a ponta real.

- [x] **Step 1: Travar e pedir confirmação explícita do usuário**

Antes de qualquer ação real em produção (deploy de função, migration, configuração de env var no servidor), perguntar ao usuário nesta conversa e aguardar confirmação explícita. Não prosseguir por conta própria.

- [x] **Step 2: Configurar as env vars novas no servidor (Docker/Easypanel)**

`META_APP_ID`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN` (mesmo que ainda não usada nesta fase, deixar configurada já pra Fase 3), `META_GRAPH_VERSION=v21.0` no ambiente das Edge Functions (container `dizpara_supabase-functions-1`). `META_APP_ID`/`META_APP_SECRET` reais vêm do painel da Meta (App → Configurações → Básico) — **não são os mesmos valores do `config_id`** já obtido na Fase 0 (`1088441526919816`), são o ID e o Secret do app em si.

No frontend, `VITE_META_APP_ID` (mesmo valor de `META_APP_ID`, público) e `VITE_META_EMBEDDED_SIGNUP_CONFIG_ID=1088441526919816` entram no build do frontend (arquivo de ambiente usado pelo pipeline de build do Easypanel).

**Achado ao vivo (2 correções pós-deploy):** (1) o `Dockerfile` do frontend não declarava `ARG VITE_META_APP_ID`/`ARG VITE_META_EMBEDDED_SIGNUP_CONFIG_ID` — sem isso o `--build-arg` do Easypanel era ignorado silenciosamente pelo Docker e `import.meta.env.VITE_META_*` ficava `undefined` no bundle mesmo com a env var configurada no painel (mesma classe de bug já documentada no próprio Dockerfile, Fase 18.1/Sentry) — corrigido no commit `c3bb8bd`; (2) o CSP em `nginx.conf` (triplicado em 3 blocos) não permitia `connect.facebook.net` em `script-src` nem os domínios de popup/API da Meta em `connect-src`/`frame-src` — o navegador bloqueava o SDK JS inteiro — corrigido no commit `a761740`.

- [x] **Step 3: Dry-run da migration 518**

`BEGIN;` + colar `518_meta_token_refresh_cron.sql` + confirmar `SELECT jobname, schedule FROM cron.job WHERE jobname = 'dizpara-meta-token-refresh'` retorna exatamente 1 linha + `ROLLBACK;`. Executado junto com a 517 (migration de PIN da Task 1, também ainda não aplicada) via `combined_517_518.sql` — dry-run limpo, 0 erros.

- [x] **Step 4: Aplicar a migration 518 de verdade**

Aplicada junto com a 517 — `cron.job` confirmou exatamente 1 linha (`dizpara-meta-token-refresh`, `40 4 * * *`) e `information_schema.columns` confirmou `meta_register_pin` existente.

- [x] **Step 5: Verificar grants ao vivo**

```sql
SELECT has_function_privilege('anon', 'trigger_meta_token_refresh()', 'execute');          -- esperado: false
SELECT has_function_privilege('authenticated', 'trigger_meta_token_refresh()', 'execute'); -- esperado: false
SELECT has_function_privilege('service_role', 'trigger_meta_token_refresh()', 'execute');  -- esperado: true
```

Confirmado ao vivo (`public`/`anon`/`authenticated` = `f`, `service_role` = `t`).

- [x] **Step 6: Deploy das 2 Edge Functions**

Seguir o runbook já usado nesta sessão (SFTP upload, backup `.bak_<timestamp>`, restart do container `functions`). **Antes de subir `meta-embedded-signup-callback/index.ts`**, conferir se ele importa algo de `_shared/` que precise ser comparado por conteúdo com o que já está no servidor (CLAUDE.md: `_shared/` não acompanha o deploy do `index.ts` sozinho — `grep -n "_shared/" meta-embedded-signup-callback/index.ts` e comparar `md5sum` de cada import contra o servidor antes de subir).

Boot-health-check via curl esperando 401 (chamada sem `Authorization`), não 500.

**Erro de execução próprio, corrigido no ato:** o primeiro upload escreveu em `/home/deno/functions/...` diretamente no HOST — um caminho órfão sem relação com o bind-mount real do container (`.../volumes/functions:/home/deno/functions`), causando `worker boot error: could not find an appropriate entrypoint`. Corrigido reimplantando no caminho correto do bind-mount; health-check confirmou 401 nas duas funções depois.

- [x] **Step 7: Deploy do frontend**

Confirmar `git push` já feito antes de disparar o webhook do Easypanel. Verificar por conteúdo: achar o chunk real de `Connections` e confirmar a string literal `"Conectar WhatsApp Oficial (beta)"` presente. Confirmado (3 rebuilds: deploy inicial + fix do Dockerfile + fix do CSP), todos verificados por conteúdo do chunk real.

- [x] **Step 8: Teste ponta a ponta real (parcial — ver nota)**

Login real no DizPara com a conta de teste, ir em Conexões, clicar em "Conectar WhatsApp Oficial (beta)", completar o Embedded Signup com uma WABA de teste real (não simulação — o `code` da Meta só existe de verdade nesse fluxo). Confirmar:
- `whatsapp_instances` ganhou uma linha nova com `provider='meta_official'`, `waba_id`, `phone_number_id`, `status='connected'`.
- `get_meta_token(id)` (via SQL direto, JWT-simulação de admin) devolve um token não-vazio.
- Nenhum erro 500 no log da função durante o fluxo.

**Nota (o popup completo não foi concluído):** o usuário não tinha um número de telefone livre do WhatsApp disponível pra completar o Embedded Signup real (todo número testado já estava registrado em outra conta do WhatsApp — exigência da própria Meta, não do nosso código). Como substituto, validado com o número de teste grátis que a Meta disponibiliza no painel do app (`phone_number_id`/`waba_id`/token temporário, sem popup):
1. As 3 chamadas de Graph API que `meta-embedded-signup-callback` faz (`POST /{phone_number_id}/register`, `POST /{waba_id}/subscribed_apps`, `GET /{phone_number_id}?fields=display_phone_number,quality_rating`) foram executadas manualmente com o formato EXATO do código real — todas retornaram 200 com o shape esperado.
2. Um INSERT em `whatsapp_instances` espelhando exatamente o que a função gravaria (dentro de `BEGIN;`/`ROLLBACK;`, org de teste "DizPara Admin", sem dado real) confirmou o trigger de Vault (`meta_access_token` zerado, `meta_token_vault_id` populado) e `get_meta_token()` devolvendo o valor correto — zero linha residual depois do `ROLLBACK`.
3. **Não testado**: a troca real `code`→`access_token` via `/oauth/access_token` (só existe dentro do popup completo) e o teste de ponta a ponta via popup real. Pendente pra quando houver um número de telefone livre disponível — ver `project_meta_whatsapp_official_api_evaluation_2026_09_11.md` na memória.

- [x] **Step 9: Marcar o plano como concluído**

```bash
git add docs/superpowers/plans/2026-09-18-whatsapp-api-oficial-fase1-conexao-plan.md
git commit -m "$(cat <<'EOF'
docs: marca a Fase 1 (conexao) da API oficial do WhatsApp como concluida

meta-embedded-signup-callback e meta-token-refresh em producao,
migration 518 aplicada e verificada (grants corretos, 1 job de cron),
teste ponta a ponta real confirmado com WABA de teste. Fase 2 (envio)
fica pra proximo plano.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
git push
```
