# Ferramenta MCP (Model Context Protocol, com handshake completo) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O Agente de IA do Fluxos Plus ganha uma ferramenta que se conecta a um servidor MCP (Model Context Protocol) remoto, faz o handshake completo do protocolo e invoca uma ferramenta específica exposta por esse servidor.

**Architecture:** Um módulo compartilhado (`_shared/mcpClient.ts`) implementa o protocolo JSON-RPC 2.0 do MCP (handshake `initialize`→`notifications/initialized`→`tools/list`/`tools/call`, sem cache de sessão entre chamadas), usado tanto por uma Edge Function de descoberta (usada só no momento de configurar o nó) quanto pelo `flow-processor` (usado em tempo de execução do agente). Servidores MCP (URL + token opcional) ficam numa tabela nova, reaproveitando o Vault já usado pelas credenciais de IA — desta vez usando a coluna `vault_secret_id` (uuid) corretamente, já que uma migration anterior renomeou essa coluna em `ai_agent_credentials` e um bug real foi encontrado e corrigido nesta sessão por causa disso.

**Tech Stack:** PostgreSQL + Vault (migration), Deno (2 Edge Functions novas + 1 módulo compartilhado + `flow-processor` estendido), React + TypeScript (frontend).

## Global Constraints

- Zero token em texto puro em qualquer lugar — sempre via Vault, decifrado só por uma RPC `SECURITY DEFINER` restrita a `service_role`.
- Só servidores MCP remotos via HTTP (Streamable HTTP transport) — sem suporte a stdio local.
- V1 só suporta autenticação `Authorization: Bearer <token>` — sem OAuth, sem header customizado.
- Um nó = uma ferramenta remota específica (não o servidor inteiro) — mesmo padrão de HTTP/Calculadora/Base de Conhecimento.
- Sem cache de sessão MCP entre chamadas — cada chamada roda o handshake completo do zero.
- Servidores MCP são cadastrados inline no painel do nó (padrão de credencial), não numa seção de Configurações (padrão de documento).
- Deploy de migration e Edge Functions é manual via SSH; deploy do frontend é `git push` + "Implantar" no Easypanel.
- `npm run build` é a checagem de tipo autoritativa do frontend; `deno check`/`deno test` pro backend.
- **Correção crítica aplicada nesta sessão**: `ai_agent_credentials.vault_key` foi renomeado para `vault_secret_id` (uuid) pela migration `234_ai_agent_fixes.sql`, já aplicada em produção. `save-ai-credential/index.ts`, `LlmModelConfigPanel.tsx` e `KnowledgeBaseToolConfigPanel.tsx` referenciavam a coluna antiga e foram corrigidos (commit `dea4900`). A tabela nova `mcp_servers` desta feature já nasce com `vault_secret_id` (uuid), nunca `vault_key` (text).

---

### Task 1: Migration — tabela `mcp_servers` e RPC de leitura do token

**Files:**
- Create: `supabase/migrations/257_mcp_servers.sql`

**Interfaces:**
- Produces: tabela `public.mcp_servers` e RPC `public.get_mcp_server_key(p_server_id uuid, p_org_id uuid)` — consumidas pela Task 3 (cadastro), Task 4 (descoberta) e Task 6 (execução em tempo real).

- [ ] **Step 1: Escrever a migration**

Crie `supabase/migrations/257_mcp_servers.sql`:

```sql
-- Servidores MCP (Model Context Protocol) cadastrados por organizacao.
-- Token de autenticacao opcional, guardado no Vault via vault_secret_id (uuid),
-- MESMO PADRAO ja corrigido em ai_agent_credentials nesta sessao (NAO usar
-- vault_key/text — essa coluna foi renomeada e nao existe mais no projeto).

CREATE TABLE IF NOT EXISTS public.mcp_servers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by      uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  name            text NOT NULL,
  url             text NOT NULL,
  vault_secret_id uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.mcp_servers ENABLE ROW LEVEL SECURITY;

CREATE POLICY "mcp_servers_isolation"
  ON public.mcp_servers
  FOR ALL
  USING (org_id = public.my_org_id())
  WITH CHECK (org_id = public.my_org_id());

CREATE INDEX IF NOT EXISTS idx_mcp_servers_org
  ON public.mcp_servers(org_id, created_at DESC);

-- Busca o token decifrado do Vault, validando que o servidor pertence a org
-- antes de decifrar. Retorna NULL se o servidor nao tiver vault_secret_id
-- (servidor sem autenticacao). Mesmo padrao exato de get_ai_agent_key.
CREATE OR REPLACE FUNCTION public.get_mcp_server_key(
  p_server_id uuid,
  p_org_id    uuid
)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT decrypted_secret::text
  FROM vault.decrypted_secrets
  WHERE id = (
    SELECT vault_secret_id
    FROM public.mcp_servers
    WHERE id     = p_server_id
      AND org_id = p_org_id
  );
$$;

REVOKE ALL ON FUNCTION public.get_mcp_server_key(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_mcp_server_key(uuid, uuid) TO service_role;
```

- [ ] **Step 2: Confirmar contra o padrão existente**

Compare visualmente com a definição REAL (não o arquivo de migration antigo) de `get_ai_agent_key`, obtida via `pg_get_functiondef` direto no Postgres de produção:

```sql
CREATE OR REPLACE FUNCTION public.get_ai_agent_key(p_credential_id uuid, p_org_id uuid)
 RETURNS text
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT decrypted_secret::text
  FROM vault.decrypted_secrets
  WHERE id = (
    SELECT vault_secret_id
    FROM public.ai_agent_credentials
    WHERE id     = p_credential_id
      AND org_id = p_org_id   -- impede acesso cross-org
  );
$function$
```

Confirme que `get_mcp_server_key` segue exatamente essa estrutura (troca só o nome da tabela e dos parâmetros). Isso é intencional — a tabela `ai_agent_credentials` real em produção usa `vault_secret_id`, não `vault_key` (a migration `232_ai_agent.sql`, que usa `vault_key`, é uma versão antiga já substituída por `234_ai_agent_fixes.sql`, que renomeou a coluna e já está aplicada).

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/257_mcp_servers.sql
git commit -m "feat(db): tabela mcp_servers e RPC get_mcp_server_key"
```

---

### Task 2: Módulo compartilhado `_shared/mcpClient.ts` — protocolo MCP (handshake, JSON-RPC, SSE)

**Files:**
- Create: `supabase/functions/_shared/mcpClient.ts`
- Create: `supabase/functions/_shared/mcpClient.test.ts`

**Interfaces:**
- Produces: `parseJsonRpcResponse(bodyText: string, contentType: string): { result?: unknown; error?: { code: number; message: string } }`, `mcpListTools(url: string, token?: string): Promise<McpToolDef[]>`, `mcpCallTool(url: string, token: string | undefined, toolName: string, args: Record<string, unknown>): Promise<McpContentBlock[]>`, tipos `McpToolDef = { name: string; description?: string; inputSchema: Record<string, unknown> }` e `McpContentBlock = { type: string; text?: string }` — consumidos pela Task 3 (Edge Function de descoberta, indiretamente via Task 4) e pela Task 6 (`executeMcpTool` no `flow-processor`).

- [ ] **Step 1: Escrever os testes do parser JSON-RPC (RED)**

Crie `supabase/functions/_shared/mcpClient.test.ts`:

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { parseJsonRpcResponse } from './mcpClient.ts'

Deno.test('parseJsonRpcResponse - corpo JSON puro com resultado', () => {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [] } })
  const parsed = parseJsonRpcResponse(body, 'application/json')
  assertEquals(parsed.result, { tools: [] })
  assertEquals(parsed.error, undefined)
})

Deno.test('parseJsonRpcResponse - corpo JSON puro com erro', () => {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found' } })
  const parsed = parseJsonRpcResponse(body, 'application/json')
  assertEquals(parsed.error, { code: -32601, message: 'Method not found' })
  assertEquals(parsed.result, undefined)
})

Deno.test('parseJsonRpcResponse - corpo SSE com um único evento data:', () => {
  const body = 'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"ok":true}}\n\n'
  const parsed = parseJsonRpcResponse(body, 'text/event-stream')
  assertEquals(parsed.result, { ok: true })
})

Deno.test('parseJsonRpcResponse - corpo SSE com múltiplas linhas data:, usa a última', () => {
  const body = 'data: {"jsonrpc":"2.0","id":1,"result":{"first":true}}\n\ndata: {"jsonrpc":"2.0","id":2,"result":{"second":true}}\n\n'
  const parsed = parseJsonRpcResponse(body, 'text/event-stream')
  assertEquals(parsed.result, { second: true })
})

Deno.test('parseJsonRpcResponse - SSE sem linha data: lança erro', () => {
  let threw = false
  try {
    parseJsonRpcResponse('event: ping\n\n', 'text/event-stream')
  } catch {
    threw = true
  }
  assertEquals(threw, true)
})
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `deno test supabase/functions/_shared/mcpClient.test.ts`
Expected: FAIL — `mcpClient.ts` não existe.

- [ ] **Step 3: Implementar `mcpClient.ts`**

Crie `supabase/functions/_shared/mcpClient.ts`:

```ts
// Cliente MCP (Model Context Protocol) minimo, sobre o transporte "Streamable
// HTTP": JSON-RPC 2.0 via POST, resposta em JSON puro ou em um unico evento
// SSE. Sem cache de sessao entre chamadas — cada chamada roda o handshake
// completo (initialize -> notifications/initialized -> tools/list|tools/call)
// do zero, coerente com uma Edge Function sem estado.

export type McpToolDef = {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

export type McpContentBlock = {
  type: string
  text?: string
}

export function parseJsonRpcResponse(
  bodyText: string,
  contentType: string,
): { result?: unknown; error?: { code: number; message: string } } {
  let jsonText = bodyText
  if (contentType.includes('text/event-stream')) {
    const dataLines = bodyText
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter((line) => line.length > 0)
    if (dataLines.length === 0) throw new Error('Resposta SSE do servidor MCP sem nenhuma linha "data:"')
    jsonText = dataLines[dataLines.length - 1]
  }
  const parsed = JSON.parse(jsonText) as {
    jsonrpc?: string
    result?: unknown
    error?: { code: number; message: string }
  }
  if (parsed.error) return { error: parsed.error }
  return { result: parsed.result }
}

async function mcpRequest(
  url: string,
  token: string | undefined,
  method: string,
  params: unknown,
  id: number | null,
  sessionId?: string,
): Promise<{ result?: unknown; sessionId?: string }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream',
  }
  if (token) headers['Authorization'] = `Bearer ${token}`
  if (sessionId) headers['Mcp-Session-Id'] = sessionId

  const body: Record<string, unknown> = { jsonrpc: '2.0', method, params: params ?? {} }
  if (id !== null) body.id = id

  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
  const returnedSessionId = res.headers.get('Mcp-Session-Id') ?? undefined

  if (id === null) {
    // notificacao (ex: notifications/initialized) — sem corpo de resposta esperado
    return { sessionId: returnedSessionId }
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Servidor MCP retornou ${res.status}: ${text.slice(0, 300)}`)
  }

  const contentType = res.headers.get('Content-Type') ?? ''
  const bodyText = await res.text()
  const { result, error } = parseJsonRpcResponse(bodyText, contentType)
  if (error) throw new Error(`Erro MCP: ${error.message}`)
  return { result, sessionId: returnedSessionId }
}

async function mcpHandshake(url: string, token?: string): Promise<string | undefined> {
  const initResult = await mcpRequest(url, token, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'DizPara', version: '1.0.0' },
  }, 1)
  const sessionId = initResult.sessionId
  await mcpRequest(url, token, 'notifications/initialized', {}, null, sessionId)
  return sessionId
}

export async function mcpListTools(url: string, token?: string): Promise<McpToolDef[]> {
  const sessionId = await mcpHandshake(url, token)
  const { result } = await mcpRequest(url, token, 'tools/list', {}, 2, sessionId)
  const tools = (result as { tools?: McpToolDef[] } | undefined)?.tools ?? []
  return tools
}

export async function mcpCallTool(
  url: string,
  token: string | undefined,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpContentBlock[]> {
  const sessionId = await mcpHandshake(url, token)
  const { result } = await mcpRequest(url, token, 'tools/call', { name: toolName, arguments: args }, 2, sessionId)
  const content = (result as { content?: McpContentBlock[] } | undefined)?.content ?? []
  return content
}
```

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `deno test supabase/functions/_shared/mcpClient.test.ts`
Expected: `ok | 5 passed | 0 failed`

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/mcpClient.ts supabase/functions/_shared/mcpClient.test.ts
git commit -m "feat(mcp): modulo compartilhado do protocolo MCP (handshake, JSON-RPC, SSE)"
```

---

### Task 3: Edge Function `save-mcp-server`

**Files:**
- Create: `supabase/functions/save-mcp-server/index.ts`

**Interfaces:**
- Consumes: tabela/RPC da Task 1 (INSERT direto), `create_ai_vault_secret` (RPC pré-existente, já usada por `save-ai-credential`).
- Produces: endpoint HTTP `POST /functions/v1/save-mcp-server`, consumido pela Task 7 (frontend).

- [ ] **Step 1: Escrever a Edge Function**

Crie `supabase/functions/save-mcp-server/index.ts`, seguindo exatamente o boilerplate de auth/CORS/role-gate de `supabase/functions/save-ai-credential/index.ts` (JÁ CORRIGIDO nesta sessão para usar `vault_secret_id` — use esse arquivo, não uma versão antiga, como referência):

```ts
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

const ALLOWED_ORIGINS = ['https://dizpara.com', 'https://www.dizpara.com', 'http://localhost:5173']

function corsHeaders(origin: string | null): Record<string, string> {
  const allowed = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Vary': 'Origin',
  }
}

function json(body: unknown, status: number, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin')

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(origin) })
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405, origin)

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return json({ error: 'Não autorizado' }, 401, origin)

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const anonClient = createClient(SUPABASE_URL, ANON_KEY)

  const { data: { user }, error: authErr } = await anonClient.auth.getUser(jwt)
  if (authErr || !user) return json({ error: 'Token inválido' }, 401, origin)

  const { data: profile, error: profileErr } = await supabase
    .from('profiles')
    .select('org_id, role')
    .eq('id', user.id)
    .single()
  if (profileErr || !profile) return json({ error: 'Perfil não encontrado' }, 404, origin)
  if (!['owner', 'admin'].includes(profile.role)) {
    return json({ error: 'Apenas owner ou admin podem cadastrar servidores MCP' }, 403, origin)
  }
  const orgId: string = profile.org_id

  let body: { name?: unknown; url?: unknown; auth_token?: unknown }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Payload JSON inválido' }, 400, origin)
  }

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const url = typeof body.url === 'string' ? body.url.trim() : ''
  const authToken = typeof body.auth_token === 'string' ? body.auth_token : ''

  if (!name || name.length > 80) {
    return json({ error: 'O campo "name" deve ter entre 1 e 80 caracteres' }, 400, origin)
  }
  if (!url) {
    return json({ error: 'O campo "url" é obrigatório' }, 400, origin)
  }
  try {
    const parsed = new URL(url)
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return json({ error: 'A URL do servidor MCP deve usar http:// ou https://' }, 400, origin)
    }
  } catch {
    return json({ error: 'URL inválida' }, 400, origin)
  }

  let vaultSecretId: string | null = null
  if (authToken.trim()) {
    const vaultSecretName = `mcp_${orgId}_${Date.now()}`
    const { data: secretId, error: vaultErr } = await supabase
      .rpc('create_ai_vault_secret', {
        p_secret: authToken,
        p_name: vaultSecretName,
        p_description: `MCP server token: ${name} — org ${orgId}`,
      })
    if (vaultErr || !secretId) {
      console.error('[save-mcp-server] vault error:', vaultErr?.message)
      return json({ error: 'Erro ao armazenar o token de autenticação' }, 500, origin)
    }
    vaultSecretId = secretId as string
  }

  const { data: server, error: insertErr } = await supabase
    .from('mcp_servers')
    .insert({
      org_id: orgId,
      created_by: user.id,
      name,
      url,
      vault_secret_id: vaultSecretId,
    })
    .select('id')
    .single()

  if (insertErr || !server) {
    if (vaultSecretId) {
      const { error: rollbackErr } = await supabase.rpc('delete_ai_vault_secret', { p_secret_id: vaultSecretId })
      if (rollbackErr) console.warn('[save-mcp-server] rollback do vault falhou:', rollbackErr)
    }
    console.error('[save-mcp-server] insert error:', insertErr?.message)
    return json({ error: 'Erro ao salvar servidor MCP' }, 500, origin)
  }

  return json({ id: server.id }, 201, origin)
})
```

- [ ] **Step 2: Verificar tipos**

Run: `deno check supabase/functions/save-mcp-server/index.ts`
Expected: sem erros.

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/save-mcp-server/
git commit -m "feat(mcp): edge function de cadastro de servidor MCP"
```

---

### Task 4: Edge Function `mcp-discover-tools`

**Files:**
- Create: `supabase/functions/mcp-discover-tools/index.ts`

**Interfaces:**
- Consumes: `mcpListTools` (Task 2), `get_mcp_server_key` (Task 1).
- Produces: endpoint HTTP `POST /functions/v1/mcp-discover-tools`, consumido pela Task 7 (frontend).

- [ ] **Step 1: Escrever a Edge Function**

Crie `supabase/functions/mcp-discover-tools/index.ts`. Mesmo boilerplate de auth (JWT → `org_id` via `profiles`), SEM exigência de `owner`/`admin` (qualquer membro que edita fluxos pode descobrir ferramentas de um servidor já cadastrado — mesmo nível de acesso de escolher uma credencial existente):

```ts
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { mcpListTools } from '../_shared/mcpClient.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

const ALLOWED_ORIGINS = ['https://dizpara.com', 'https://www.dizpara.com', 'http://localhost:5173']

function corsHeaders(origin: string | null): Record<string, string> {
  const allowed = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Vary': 'Origin',
  }
}

function json(body: unknown, status: number, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin')

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(origin) })
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405, origin)

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return json({ error: 'Não autorizado' }, 401, origin)

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)
  const jwt = authHeader.replace(/^Bearer\s+/i, '')
  const anonClient = createClient(SUPABASE_URL, ANON_KEY)

  const { data: { user }, error: authErr } = await anonClient.auth.getUser(jwt)
  if (authErr || !user) return json({ error: 'Token inválido' }, 401, origin)

  const { data: profile, error: profileErr } = await supabase
    .from('profiles')
    .select('org_id')
    .eq('id', user.id)
    .single()
  if (profileErr || !profile) return json({ error: 'Perfil não encontrado' }, 404, origin)
  const orgId: string = profile.org_id

  let body: { mcp_server_id?: unknown }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Payload JSON inválido' }, 400, origin)
  }
  const serverId = typeof body.mcp_server_id === 'string' ? body.mcp_server_id : ''
  if (!serverId) return json({ error: 'mcp_server_id é obrigatório' }, 400, origin)

  const { data: server, error: serverErr } = await supabase
    .from('mcp_servers')
    .select('id, url')
    .eq('id', serverId)
    .eq('org_id', orgId)
    .single()
  if (serverErr || !server) return json({ error: 'Servidor MCP não encontrado para esta organização' }, 404, origin)

  let token: string | undefined
  const { data: keyData } = await supabase.rpc('get_mcp_server_key', {
    p_server_id: serverId,
    p_org_id: orgId,
  })
  if (keyData) token = keyData as string

  try {
    const tools = await mcpListTools(server.url, token)
    return json({ tools }, 200, origin)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[mcp-discover-tools] handshake error:', msg)
    return json({ error: `Não foi possível conectar ao servidor MCP: ${msg}` }, 502, origin)
  }
})
```

- [ ] **Step 2: Verificar tipos**

Run: `deno check supabase/functions/mcp-discover-tools/index.ts`
Expected: sem erros.

- [ ] **Step 3: Commit**

```bash
git add supabase/functions/mcp-discover-tools/
git commit -m "feat(mcp): edge function de descoberta de ferramentas de um servidor MCP"
```

---

### Task 5: Backend — `McpToolNode` no `flow-processor`

**Files:**
- Modify: `supabase/functions/flow-processor/ai-agent-handler.ts`
- Modify: `supabase/functions/flow-processor/index.ts`
- Create: `supabase/functions/flow-processor/mcpToolFormat.test.ts`

**Interfaces:**
- Consumes: `mcpCallTool` (Task 2), `get_mcp_server_key` (Task 1).
- Produces: `McpToolNode` entra em `ToolNode = HttpToolNode | CalculatorToolNode | KnowledgeBaseToolNode | McpToolNode` — consumido pela Task 6 (frontend, só o `type` string). `formatMcpToolResult`/`translateJsonSchemaToGeminiSchema` — funções puras testáveis.

- [ ] **Step 1: Escrever os testes das funções puras (RED)**

Crie `supabase/functions/flow-processor/mcpToolFormat.test.ts`:

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { formatMcpToolResult, translateJsonSchemaToGeminiSchema } from './ai-agent-handler.ts'

Deno.test('formatMcpToolResult - lista de conteúdo vazia', () => {
  assertEquals(formatMcpToolResult([]), 'A ferramenta MCP não retornou conteúdo de texto.')
})

Deno.test('formatMcpToolResult - um bloco de texto', () => {
  assertEquals(formatMcpToolResult([{ type: 'text', text: 'Resultado da ferramenta.' }]), 'Resultado da ferramenta.')
})

Deno.test('formatMcpToolResult - múltiplos blocos de texto concatenados', () => {
  const result = formatMcpToolResult([
    { type: 'text', text: 'Primeiro bloco.' },
    { type: 'text', text: 'Segundo bloco.' },
  ])
  assertEquals(result, 'Primeiro bloco.\n\nSegundo bloco.')
})

Deno.test('formatMcpToolResult - ignora blocos que não são texto', () => {
  const result = formatMcpToolResult([
    { type: 'image', text: undefined },
    { type: 'text', text: 'Só este conta.' },
  ])
  assertEquals(result, 'Só este conta.')
})

Deno.test('translateJsonSchemaToGeminiSchema - tipos primitivos', () => {
  assertEquals(translateJsonSchemaToGeminiSchema({ type: 'string' }), { type: 'STRING' })
  assertEquals(translateJsonSchemaToGeminiSchema({ type: 'number' }), { type: 'NUMBER' })
  assertEquals(translateJsonSchemaToGeminiSchema({ type: 'boolean' }), { type: 'BOOLEAN' })
})

Deno.test('translateJsonSchemaToGeminiSchema - objeto com propriedades aninhadas', () => {
  const input = {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'A busca' },
      limit: { type: 'number' },
    },
    required: ['query'],
  }
  const result = translateJsonSchemaToGeminiSchema(input)
  assertEquals(result, {
    type: 'OBJECT',
    properties: {
      query: { type: 'STRING', description: 'A busca' },
      limit: { type: 'NUMBER' },
    },
    required: ['query'],
  })
})

Deno.test('translateJsonSchemaToGeminiSchema - array de objetos', () => {
  const input = { type: 'array', items: { type: 'object', properties: { id: { type: 'string' } } } }
  const result = translateJsonSchemaToGeminiSchema(input)
  assertEquals(result, { type: 'ARRAY', items: { type: 'OBJECT', properties: { id: { type: 'STRING' } } } })
})

Deno.test('translateJsonSchemaToGeminiSchema - schema vazio', () => {
  assertEquals(translateJsonSchemaToGeminiSchema({}), {})
})
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `deno test supabase/functions/flow-processor/mcpToolFormat.test.ts`
Expected: FAIL — `formatMcpToolResult`/`translateJsonSchemaToGeminiSchema` não existem em `ai-agent-handler.ts`.

- [ ] **Step 3: Adicionar tipos, funções puras e executor**

Adicione a `ai-agent-handler.ts`, logo após a seção "Knowledge Base Tool" já existente. Primeiro, o import do módulo compartilhado — adicione no topo do arquivo, junto aos outros imports:

```ts
import { mcpCallTool } from '../_shared/mcpClient.ts'
```

Depois, no final do arquivo (mesma região das outras ferramentas):

```ts
// ============================================================
// MCP Tool — conecta a um servidor MCP remoto e chama uma ferramenta específica
// ============================================================

export type McpToolPayload = {
  tool_name?: string
  tool_description?: string
  mcp_server_id: string
  mcp_tool_name: string
  mcp_input_schema: Record<string, unknown>
}

export type McpToolNode = {
  id: string
  type: 'mcp_tool'
  payload: McpToolPayload
}

export function formatMcpToolResult(content: Array<{ type: string; text?: string }>): string {
  const textBlocks = content.filter((c) => c.type === 'text' && c.text).map((c) => c.text as string)
  if (textBlocks.length === 0) return 'A ferramenta MCP não retornou conteúdo de texto.'
  return textBlocks.join('\n\n')
}

const JSON_SCHEMA_TYPE_TO_GEMINI: Record<string, string> = {
  string: 'STRING',
  number: 'NUMBER',
  integer: 'INTEGER',
  boolean: 'BOOLEAN',
  object: 'OBJECT',
  array: 'ARRAY',
}

export function translateJsonSchemaToGeminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  const schemaType = schema.type
  if (typeof schemaType === 'string' && JSON_SCHEMA_TYPE_TO_GEMINI[schemaType]) {
    result.type = JSON_SCHEMA_TYPE_TO_GEMINI[schemaType]
  }
  if (typeof schema.description === 'string') result.description = schema.description
  if (schema.properties && typeof schema.properties === 'object') {
    result.properties = Object.fromEntries(
      Object.entries(schema.properties as Record<string, Record<string, unknown>>).map(([key, value]) => [
        key,
        translateJsonSchemaToGeminiSchema(value),
      ]),
    )
  }
  if (schema.items && typeof schema.items === 'object') {
    result.items = translateJsonSchemaToGeminiSchema(schema.items as Record<string, unknown>)
  }
  if (Array.isArray(schema.required)) result.required = schema.required
  return result
}

export async function executeMcpTool(
  tool: McpToolNode,
  toolArgs: Record<string, unknown>,
  supabase: ReturnType<typeof createClient>,
  orgId: string,
): Promise<string> {
  try {
    const { data: server, error: serverErr } = await supabase
      .from('mcp_servers')
      .select('url')
      .eq('id', tool.payload.mcp_server_id)
      .eq('org_id', orgId)
      .single()
    if (serverErr || !server) return JSON.stringify({ error: 'Servidor MCP não encontrado' })

    const { data: keyData } = await supabase.rpc('get_mcp_server_key', {
      p_server_id: tool.payload.mcp_server_id,
      p_org_id: orgId,
    })
    const token = keyData ? (keyData as string) : undefined

    const content = await mcpCallTool(server.url, token, tool.payload.mcp_tool_name, toolArgs)
    return JSON.stringify({ result: formatMcpToolResult(content) })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return JSON.stringify({ error: msg })
  }
}
```

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `deno test supabase/functions/flow-processor/mcpToolFormat.test.ts`
Expected: `ok | 8 passed | 0 failed`

- [ ] **Step 5: Adicionar à união `ToolNode`**

Troque:

```ts
export type ToolNode = HttpToolNode | CalculatorToolNode | KnowledgeBaseToolNode
```

por:

```ts
export type ToolNode = HttpToolNode | CalculatorToolNode | KnowledgeBaseToolNode | McpToolNode
```

- [ ] **Step 6: Generalizar `toolDesc`**

Localize `function toolDesc(t: ToolNode): string` e adicione um branch novo antes do fallback final:

```ts
function toolDesc(t: ToolNode): string {
  if (t.payload.tool_description) return sanitizeToolText(t.payload.tool_description)
  if (t.type === 'calculator_tool') return 'Calculadora — avalia expressões matemáticas'
  if (t.type === 'knowledge_base_tool') return 'Busca informações na base de conhecimento da empresa'
  if (t.type === 'mcp_tool') return `Ferramenta MCP: ${t.payload.mcp_tool_name}`
  return `Ferramenta HTTP ${(t as HttpToolNode).payload.method ?? 'GET'}`
}
```

- [ ] **Step 7: Generalizar os 3 schema builders**

Localize `buildOpenAiTools`/`buildAnthropicTools`/`buildGeminiTools` (hoje com ternários de 3 opções: `calculator_tool` → `knowledge_base_tool` → padrão HTTP). Troque cada um para 4 opções, usando `payload.mcp_input_schema` direto para OpenAI/Anthropic e `translateJsonSchemaToGeminiSchema(payload.mcp_input_schema)` para Gemini:

```ts
function buildOpenAiTools(toolNodes: ToolNode[]): OpenAiTool[] {
  return toolNodes.map(t => ({
    type: 'function',
    function: {
      name: toolName(t),
      description: toolDesc(t),
      parameters:
        t.type === 'calculator_tool' ? CALCULATOR_PARAMETERS_OPENAI :
        t.type === 'knowledge_base_tool' ? KB_PARAMETERS_OPENAI :
        t.type === 'mcp_tool' ? t.payload.mcp_input_schema :
        TOOL_PARAMETERS_OPENAI,
    },
  }))
}

function buildAnthropicTools(toolNodes: ToolNode[]): AnthropicTool[] {
  return toolNodes.map(t => ({
    name: toolName(t),
    description: toolDesc(t),
    input_schema:
      t.type === 'calculator_tool' ? CALCULATOR_PARAMETERS_ANTHROPIC :
      t.type === 'knowledge_base_tool' ? KB_PARAMETERS_ANTHROPIC :
      t.type === 'mcp_tool' ? t.payload.mcp_input_schema :
      TOOL_PARAMETERS_ANTHROPIC,
  }))
}

function buildGeminiTools(toolNodes: ToolNode[]): GeminiTool[] {
  return [{
    function_declarations: toolNodes.map(t => ({
      name: toolName(t),
      description: toolDesc(t),
      parameters:
        t.type === 'calculator_tool' ? CALCULATOR_PARAMETERS_GEMINI :
        t.type === 'knowledge_base_tool' ? KB_PARAMETERS_GEMINI :
        t.type === 'mcp_tool' ? translateJsonSchemaToGeminiSchema(t.payload.mcp_input_schema) :
        TOOL_PARAMETERS_GEMINI,
    })),
  }]
}
```

- [ ] **Step 8: Rotear os 3 pontos de dispatch**

Cada um dos 3 pontos de dispatch dentro de `callAiProvider` tem hoje uma cadeia de 3 opções (`calculator_tool` → `knowledge_base_tool` → HTTP). Troque cada uma para 4 opções — **OpenAI**:

```ts
        const toolResult = matchedTool
          ? matchedTool.type === 'calculator_tool'
            ? await executeCalculatorTool(matchedTool, args)
            : matchedTool.type === 'knowledge_base_tool'
              ? await executeKnowledgeBaseTool(matchedTool, args, supabase, orgId)
              : matchedTool.type === 'mcp_tool'
                ? await executeMcpTool(matchedTool, args, supabase, orgId)
                : await executeHttpTool(matchedTool, args)
          : JSON.stringify({ error: `Ferramenta '${tc.function.name}' não encontrada` })
```

**Anthropic** (mesmo padrão, variável `args` já derivada de `tuBlock.input`):

```ts
          const toolResult = matchedTool
            ? matchedTool.type === 'calculator_tool'
              ? await executeCalculatorTool(matchedTool, args)
              : matchedTool.type === 'knowledge_base_tool'
                ? await executeKnowledgeBaseTool(matchedTool, args, supabase, orgId)
                : matchedTool.type === 'mcp_tool'
                  ? await executeMcpTool(matchedTool, args, supabase, orgId)
                  : await executeHttpTool(matchedTool, args)
            : JSON.stringify({ error: `Ferramenta '${tuBlock.name!}' não encontrada` })
```

**Gemini** (mesmo padrão, variável `fc.args ?? {}`):

```ts
          const toolResult = matchedTool
            ? matchedTool.type === 'calculator_tool'
              ? await executeCalculatorTool(matchedTool, fc.args ?? {})
              : matchedTool.type === 'knowledge_base_tool'
                ? await executeKnowledgeBaseTool(matchedTool, fc.args ?? {}, supabase, orgId)
                : matchedTool.type === 'mcp_tool'
                  ? await executeMcpTool(matchedTool, fc.args ?? {}, supabase, orgId)
                  : await executeHttpTool(matchedTool, fc.args ?? {})
            : JSON.stringify({ error: `Ferramenta '${fc.name}' não encontrada` })
```

- [ ] **Step 9: Ampliar o filtro de `toolNodes` em `index.ts`**

Localize o `.map()`/`.filter()` que constrói `toolNodes` dentro de `executeAiAgentNode` (busca por `n.type === 'http_tool' || n.type === 'calculator_tool' || n.type === 'knowledge_base_tool'`) e amplie para incluir `mcp_tool`:

```ts
      .map((e: FlowEdge) => nodes.find((n: FlowNode) => n.id === e.source && (n.type === 'http_tool' || n.type === 'calculator_tool' || n.type === 'knowledge_base_tool' || n.type === 'mcp_tool')))
      .filter(Boolean)
      .map((n: FlowNode) => ({ id: n.id, type: n.type as 'http_tool' | 'calculator_tool' | 'knowledge_base_tool' | 'mcp_tool', payload: (n.data?.payload ?? {}) as Record<string, unknown> })) as ToolNode[]
```

(O cast final `as ToolNode[]` já existe desde a fase da Base de Conhecimento — mantenha-o, só amplie a união de tipos do `type`.)

- [ ] **Step 10: Rodar testes e verificar tipos**

Run: `deno test --no-check supabase/functions/flow-processor/mathEval.test.ts supabase/functions/flow-processor/knowledgeBaseFormat.test.ts supabase/functions/flow-processor/mcpToolFormat.test.ts`
Expected: `10 passed`, `3 passed`, `8 passed` — nenhuma das suítes já existentes pode ter sido afetada.

Run: `deno check supabase/functions/flow-processor/ai-agent-handler.ts supabase/functions/flow-processor/index.ts`
Expected: nenhum erro novo além dos já pré-existentes (compare a contagem antes/depois via `git stash`/`git stash pop`, mesma disciplina das tarefas anteriores desta série).

- [ ] **Step 11: Commit**

```bash
git add supabase/functions/flow-processor/ai-agent-handler.ts supabase/functions/flow-processor/index.ts supabase/functions/flow-processor/mcpToolFormat.test.ts
git commit -m "feat(ai-agent): adicionar McpToolNode e rotear chamadas de ferramentas MCP"
```

---

### Task 6: Frontend — nó visual, painel de configuração em 2 passos (servidor + ferramenta)

**Files:**
- Modify: `src/components/features/flow-editor/types.ts`
- Create: `src/components/features/flow-editor/nodes/McpToolNode.tsx`
- Create: `src/components/features/flow-editor/McpToolConfigPanel.tsx`
- Modify: `src/components/features/flow-editor/PortNodeSelectorPanel.tsx`
- Modify: `src/components/features/flow-editor/FlowEditor.tsx`
- Modify: `src/components/features/flow-editor/FlowConfigPanel.tsx`

**Interfaces:**
- Consumes: nenhuma interface de tarefas anteriores (frontend não importa `ai-agent-handler.ts`); chama os endpoints HTTP das Tasks 3/4.
- Produces: nenhuma interface consumida por outra tarefa.

- [ ] **Step 1: Tipos em `types.ts`**

Adicione `'mcp_tool'` ao union `FlowNodeType` (mesma linha onde `'knowledge_base_tool'` já está). Adicione, no mesmo bloco de tipos das outras ferramentas:

```ts
export type McpToolPayload = {
  tool_name?: string
  tool_description?: string
  mcp_server_id?: string
  mcp_tool_name?: string
  mcp_input_schema?: Record<string, unknown>
}

export type McpToolNodeData = {
  label: string
  payload: McpToolPayload
}
```

Adicione `McpToolNodeData` à união `FlowNodeData` (mesmo lugar onde `KnowledgeBaseToolNodeData` já está).

- [ ] **Step 2: Criar `McpToolNode.tsx`**

Crie `src/components/features/flow-editor/nodes/McpToolNode.tsx`, seguindo o mesmo padrão visual de `KnowledgeBaseToolNode.tsx` (handle `tool-out`, `useFlowRun`/`nodeRunRing`), com ícone `Plugs` (plugue, metáfora de conexão) e cor roxa (nenhuma ferramenta anterior usa essa cor):

```tsx
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Plugs } from '@phosphor-icons/react'
import { useFlowRun, nodeRunRing } from '../FlowRunContext'
import type { McpToolPayload } from '../types'

const ACCENT = '#8b5cf6'

export function McpToolNode({ data, selected, id }: NodeProps) {
  const { nodeStatuses } = useFlowRun()
  const runStatus = nodeStatuses[id] ?? null
  const isRunning = runStatus === 'running'
  const ringClass = runStatus && !isRunning ? nodeRunRing(runStatus) : ''

  const payload = ((data as Record<string, unknown>).payload ?? {}) as McpToolPayload
  const toolName = payload.tool_name ?? ((data as Record<string, unknown>).label as string | undefined) ?? 'MCP'

  return (
    <div
      className={`rounded-xl ${ringClass} ${isRunning ? 'flow-node-running' : ''}`}
      style={{ minWidth: 140, maxWidth: 180 }}
    >
      <div
        className="rounded-xl overflow-hidden"
        style={{
          background: '#0a1628',
          border: selected ? `2px solid ${ACCENT}` : `1px solid rgba(139,92,246,0.25)`,
          boxShadow: selected
            ? `0 0 0 1px ${ACCENT}33, 0 8px 24px rgba(0,0,0,0.5)`
            : '0 4px 16px rgba(0,0,0,0.35)',
        }}
      >
        <Handle
          type="source"
          position={Position.Top}
          id="tool-out"
          style={{ top: -5, width: 10, height: 10, background: ACCENT, border: '2px solid #1e293b', boxShadow: `0 0 6px ${ACCENT}80` }}
        />

        <div className="flex items-center gap-2 px-3 pt-3 pb-2">
          <div
            className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
            style={{ background: 'rgba(139,92,246,0.12)', border: '1px solid rgba(139,92,246,0.25)' }}
          >
            <Plugs size={14} color={ACCENT} weight="bold" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[9px] font-medium uppercase tracking-wider" style={{ color: 'rgba(139,92,246,0.6)' }}>
              Ferramenta
            </div>
            <div className="text-[11px] font-semibold text-white truncate">{toolName}</div>
          </div>
        </div>

        <div className="px-3 pb-3">
          <span className="text-[10px] text-slate-400">
            {payload.mcp_server_id && payload.mcp_tool_name ? 'Configurado' : 'Sem servidor/ferramenta'}
          </span>
        </div>
      </div>
    </div>
  )
}
```

- [ ] **Step 3: Criar `McpToolConfigPanel.tsx`**

Painel em 2 passos: escolher/cadastrar servidor (mesmo padrão inline já corrigido em `KnowledgeBaseSection.tsx`), depois descobrir e escolher uma ferramenta remota:

```tsx
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Eye, EyeSlash, Lock } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabase'
import { CustomSelect } from '@/components/ui/custom-select'
import type { McpToolPayload } from './types'

const inputCls =
  'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-300'
const labelCls = 'block text-xs font-medium text-slate-600 mb-1'
const fieldCls = 'flex flex-col'

type Props = {
  nodeId: string
  payload: McpToolPayload
  orgId?: string
  onChangeData: (nodeId: string, newData: Record<string, unknown>) => void
}

type McpServer = { id: string; name: string }
type McpTool = { name: string; description?: string; inputSchema: Record<string, unknown> }

export function McpToolConfigPanel({ nodeId, payload, orgId, onChangeData }: Props) {
  const [showAddServer, setShowAddServer] = useState(false)
  const [serverName, setServerName] = useState('')
  const [serverUrl, setServerUrl] = useState('')
  const [tokenVisible, setTokenVisible] = useState(false)
  const [savingServer, setSavingServer] = useState(false)
  const [tokenFieldId] = useState(() => `mcp-token-${crypto.randomUUID()}`)

  const [tools, setTools] = useState<McpTool[]>([])
  const [discovering, setDiscovering] = useState(false)
  const [discoverError, setDiscoverError] = useState('')

  const { data: servers = [], refetch: refetchServers } = useQuery<McpServer[]>({
    queryKey: ['mcp-servers', orgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('mcp_servers')
        .select('id, name')
        .eq('org_id', orgId!)
        .order('name')
      if (error) throw error
      return data ?? []
    },
    enabled: !!orgId,
  })

  function patchPayload(fields: Partial<McpToolPayload>) {
    onChangeData(nodeId, { payload: { ...payload, ...fields } })
  }

  async function discoverTools(serverId: string) {
    setDiscovering(true)
    setDiscoverError('')
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const token = sessionData.session?.access_token
      if (!token) {
        setDiscoverError('Sessão expirada. Faça login novamente.')
        return
      }
      const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string
      const res = await fetch(`${SUPABASE_URL}/functions/v1/mcp-discover-tools`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mcp_server_id: serverId }),
      })
      const json = await res.json()
      if (!res.ok) {
        setDiscoverError(json.error ?? 'Erro ao descobrir ferramentas')
        setTools([])
        return
      }
      setTools(json.tools ?? [])
    } catch {
      setDiscoverError('Erro de conexão ao descobrir ferramentas')
      setTools([])
    } finally {
      setDiscovering(false)
    }
  }

  function handleServerChange(serverId: string) {
    patchPayload({ mcp_server_id: serverId, mcp_tool_name: undefined, mcp_input_schema: undefined })
    setTools([])
    setDiscoverError('')
    if (serverId) discoverTools(serverId)
  }

  function handleToolChange(toolName: string) {
    const selected = tools.find((t) => t.name === toolName)
    patchPayload({
      mcp_tool_name: toolName,
      mcp_input_schema: selected?.inputSchema ?? {},
      tool_description: selected?.description,
    })
  }

  async function handleSaveServer() {
    if (!serverName.trim()) {
      toast.error('Informe um nome para o servidor')
      return
    }
    if (!serverUrl.trim()) {
      toast.error('Informe a URL do servidor')
      return
    }
    if (!orgId) {
      toast.error('Organização não encontrada')
      return
    }
    setSavingServer(true)
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const token = sessionData.session?.access_token
      if (!token) {
        toast.error('Sessão expirada. Faça login novamente.')
        return
      }
      const tokenInput = document.getElementById(tokenFieldId) as HTMLInputElement | null
      const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string
      const res = await fetch(`${SUPABASE_URL}/functions/v1/save-mcp-server`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: serverName.trim(), url: serverUrl.trim(), auth_token: tokenInput?.value ?? '' }),
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        toast.error(err.error ?? 'Erro ao salvar servidor MCP')
        return
      }
      const result = (await res.json()) as { id?: string }
      await refetchServers()
      if (result.id) {
        handleServerChange(result.id)
      }
      setServerName('')
      setServerUrl('')
      if (tokenInput) tokenInput.value = ''
      setShowAddServer(false)
      toast.success('Servidor MCP salvo com segurança')
    } catch {
      toast.error('Erro ao salvar servidor MCP')
    } finally {
      setSavingServer(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className={fieldCls}>
        <label className={labelCls}>Servidor MCP</label>
        {servers.length > 0 ? (
          <CustomSelect
            value={payload.mcp_server_id ?? ''}
            onValueChange={handleServerChange}
            options={servers.map((s) => ({ value: s.id, label: s.name }))}
            placeholder="Selecionar servidor…"
            size="sm"
          />
        ) : (
          <p className="text-xs text-slate-400 bg-slate-50 rounded-lg px-3 py-2">Nenhum servidor MCP cadastrado.</p>
        )}

        {!showAddServer && (
          <button
            type="button"
            onClick={() => setShowAddServer(true)}
            className="mt-1.5 text-xs text-blue-600 hover:text-blue-800 self-start"
          >
            + Adicionar servidor
          </button>
        )}

        {showAddServer && (
          <div className="mt-2 flex flex-col gap-2 border border-slate-200 rounded-lg p-3 bg-slate-50">
            <div className={fieldCls}>
              <label className={labelCls}>Nome do servidor</label>
              <input
                className={inputCls}
                type="text"
                placeholder="Ex.: Servidor MCP de suporte"
                value={serverName}
                onChange={(e) => setServerName(e.target.value)}
              />
            </div>
            <div className={fieldCls}>
              <label className={labelCls}>URL do servidor</label>
              <input
                className={inputCls}
                type="text"
                placeholder="https://…"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
              />
            </div>
            <div className={fieldCls}>
              <label className={labelCls}>Token de autenticação (opcional)</label>
              <div className="relative">
                <input
                  id={tokenFieldId}
                  className={`${inputCls} pr-10`}
                  type={tokenVisible ? 'text' : 'password'}
                  placeholder="Deixe em branco se o servidor não exigir"
                  autoComplete="off"
                />
                <button
                  type="button"
                  onClick={() => setTokenVisible((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  aria-label={tokenVisible ? 'Ocultar token' : 'Mostrar token'}
                >
                  {tokenVisible ? <EyeSlash size={16} /> : <Eye size={16} />}
                </button>
              </div>
              <p className="flex items-center gap-1 mt-1 text-[11px] text-slate-400">
                <Lock size={11} />
                Token armazenado com segurança (Vault). Nunca aparece nos logs.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleSaveServer}
                disabled={savingServer}
                className="flex-1 text-xs bg-blue-600 text-white rounded-lg py-1.5 hover:bg-blue-700 disabled:opacity-50 transition-colors"
              >
                {savingServer ? 'Salvando…' : 'Salvar'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAddServer(false)
                  setServerName('')
                  setServerUrl('')
                }}
                className="flex-1 text-xs border border-slate-200 rounded-lg py-1.5 hover:bg-slate-100 transition-colors"
              >
                Cancelar
              </button>
            </div>
          </div>
        )}
      </div>

      {payload.mcp_server_id && (
        <div className={fieldCls}>
          <div className="flex items-center justify-between mb-1">
            <label className={labelCls} style={{ marginBottom: 0 }}>Ferramenta</label>
            <button
              type="button"
              onClick={() => discoverTools(payload.mcp_server_id!)}
              disabled={discovering}
              className="text-[11px] text-blue-600 hover:text-blue-800 disabled:opacity-50"
            >
              {discovering ? 'Buscando…' : 'Recarregar ferramentas'}
            </button>
          </div>
          {discoverError && <p className="text-[11px] text-red-600 mb-1">{discoverError}</p>}
          {tools.length > 0 ? (
            <CustomSelect
              value={payload.mcp_tool_name ?? ''}
              onValueChange={handleToolChange}
              options={tools.map((t) => ({ value: t.name, label: t.name, sublabel: t.description }))}
              placeholder="Selecionar ferramenta…"
              size="sm"
            />
          ) : (
            !discovering && !discoverError && (
              <p className="text-xs text-slate-400 bg-slate-50 rounded-lg px-3 py-2">
                Nenhuma ferramenta descoberta ainda.
              </p>
            )
          )}
        </div>
      )}
    </div>
  )
}
```

- [ ] **Step 4: Wire no `FlowConfigPanel.tsx`**

Adicione o import no topo do arquivo, junto aos outros:

```ts
import { McpToolConfigPanel } from './McpToolConfigPanel'
import type { McpToolPayload } from './types'
```

Logo após o bloco `{type === 'knowledge_base_tool' && (...)}` já existente, adicione:

```tsx
{/* ---- MCP TOOL node — servidor + ferramenta remota ---- */}
{type === 'mcp_tool' && (
  <div className="p-4">
    <McpToolConfigPanel
      nodeId={id}
      payload={(data as Record<string, unknown>)?.payload as McpToolPayload ?? {}}
      orgId={orgId}
      onChangeData={onChangeData}
    />
  </div>
)}
```

- [ ] **Step 5: Adicionar a opção no `PortNodeSelectorPanel.tsx`**

Adicione `Plugs` ao import de `@phosphor-icons/react`. Troque:

```ts
const TOOLS_AVAILABLE: Array<{ id: string; label: string; description: string }> = [
  { id: 'http', label: 'HTTP Request', description: 'Requisição HTTP externa' },
  { id: 'calculator', label: 'Calculadora', description: 'Avalia expressões matemáticas (+ − × ÷)' },
  { id: 'knowledge_base', label: 'Base de Conhecimento', description: 'Busca em documentos da empresa (RAG)' },
]

const TOOL_ICON: Record<string, React.ElementType> = { http: Globe, calculator: Calculator, knowledge_base: Books }
const TOOL_ACCENT: Record<string, string> = { http: NODE_ACCENT.http, calculator: '#eab308', knowledge_base: '#22c55e' }
```

por:

```ts
const TOOLS_AVAILABLE: Array<{ id: string; label: string; description: string }> = [
  { id: 'http', label: 'HTTP Request', description: 'Requisição HTTP externa' },
  { id: 'calculator', label: 'Calculadora', description: 'Avalia expressões matemáticas (+ − × ÷)' },
  { id: 'knowledge_base', label: 'Base de Conhecimento', description: 'Busca em documentos da empresa (RAG)' },
  { id: 'mcp', label: 'MCP', description: 'Conecta a um servidor MCP externo' },
]

const TOOL_ICON: Record<string, React.ElementType> = { http: Globe, calculator: Calculator, knowledge_base: Books, mcp: Plugs }
const TOOL_ACCENT: Record<string, string> = { http: NODE_ACCENT.http, calculator: '#eab308', knowledge_base: '#22c55e', mcp: '#8b5cf6' }
```

- [ ] **Step 6: Wire em `FlowEditor.tsx`**

Importe `McpToolNode`. Adicione `mcp_tool: McpToolNode` em `NODE_TYPES`. Em `handlePortNodeSelect`, adicione um branch pra `provider === 'mcp'` logo após o branch `knowledge_base` já existente:

```ts
    } else if (portType === 'tools' && provider === 'mcp') {
      newNodeType = 'mcp_tool'
      newNodeData = {
        label: 'MCP',
        payload: {
          tool_name: 'mcp',
          tool_description: 'Chama uma ferramenta de um servidor MCP externo',
        },
      }
      edgeSourceHandle = 'tool-out'
      edgeColor = '#8b5cf6'
```

(Ordem final da cadeia: `http → calculator → knowledge_base → mcp → simple_memory → llm_model`.)

- [ ] **Step 7: Confirmar fora de `ALIAS_ELIGIBLE_TYPES`**

Leia `nodeDefaults.ts` — `mcp_tool` não deve ser adicionado a `ALIAS_ELIGIBLE_TYPES` (mesmo tratamento dos demais sub-nós de ferramenta). Não editar, só confirmar.

- [ ] **Step 8: Rodar build+testes**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: tudo verde (mesma suíte de testes reais já existente, sem regressões).

- [ ] **Step 9: Commit**

```bash
git add src/components/features/flow-editor/types.ts src/components/features/flow-editor/nodes/McpToolNode.tsx src/components/features/flow-editor/McpToolConfigPanel.tsx src/components/features/flow-editor/PortNodeSelectorPanel.tsx src/components/features/flow-editor/FlowEditor.tsx src/components/features/flow-editor/FlowConfigPanel.tsx
git commit -m "feat(fluxos-plus): no MCP com painel de configuracao em 2 passos (servidor + ferramenta)"
```

---

### Task 7: Deploy manual guiado

**Files:** nenhum (tarefa operacional).

- [ ] **Step 1: Migration**

Copiar `supabase/migrations/257_mcp_servers.sql` pro servidor via SFTP, rodar via `docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres < arquivo.sql`, confirmar sem erros. Rodar `\d public.mcp_servers` pra confirmar a coluna `vault_secret_id uuid` (NÃO `vault_key`).

- [ ] **Step 2: Deploy do módulo compartilhado + Edge Functions**

Copiar `_shared/mcpClient.ts`, as pastas novas `save-mcp-server/` e `mcp-discover-tools/` inteiras, e os arquivos atualizados de `flow-processor` (`index.ts`, `ai-agent-handler.ts`) pro servidor via SFTP — **importante**: o diretório `_shared/` precisa estar presente no MESMO caminho relativo (`../_shared/mcpClient.ts`) usado pelos imports de `mcp-discover-tools/index.ts` e `flow-processor/ai-agent-handler.ts`; copie `_shared/` para o mesmo nível de `functions/` no servidor, ao lado das pastas de cada função. Reiniciar o container `functions`, confirmar `Status` = `running`, grep nos logs por erros de import relacionados aos arquivos/pastas novos (`mcpClient`, `save-mcp-server`, `mcp-discover-tools`, `flow-processor`).

- [ ] **Step 3: Smoke test de boot**

`curl -s -i -X POST https://supabase.vnone.com.br/functions/v1/save-mcp-server` e `curl -s -i -X POST https://supabase.vnone.com.br/functions/v1/mcp-discover-tools` (sem JWT) — esperado `401 Unauthorized` estruturado em ambos (prova que os módulos novos bootaram sem crash de import, incluindo o import do `_shared/mcpClient.ts`). Mesmo teste pro `flow-processor` já feito nas fases anteriores.

- [ ] **Step 4: Deploy do frontend**

`git push origin main`, "Implantar" no `dizpara-front` do Easypanel, confirmar `Success` no log e `https://dizpara.com/` respondendo 200.

- [ ] **Step 5: Teste manual funcional completo**

Cadastrar um servidor MCP de teste (público ou com token) na nova UI do nó, confirmar que a descoberta de ferramentas funciona (lista aparece no segundo dropdown), escolher uma ferramenta, conectar num Agente de IA, perguntar algo que exija aquela ferramenta, confirmar que a IA chama a ferramenta MCP corretamente (handshake completo, sem erro) e usa o resultado na resposta.

- [ ] **Step 6: Atualizar o ledger**

Registrar em `.superpowers/sdd/progress.md` a conclusão da ferramenta MCP — última da série (Calculadora, Base de Conhecimento, MCP completos; Wikipedia permanece adiada pelo usuário).
