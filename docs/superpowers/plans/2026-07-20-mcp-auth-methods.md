# Ferramenta MCP — Múltiplos Métodos de Autenticação Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A ferramenta MCP passa a suportar 5 métodos de autenticação com o servidor remoto (Sem autenticação, Bearer, Basic, Headers customizados, OAuth Client Credentials) em vez de só nenhum/Bearer.

**Architecture:** `mcp_servers` ganha um `auth_type` discriminado; `_shared/mcpClient.ts` ganha `buildAuthHeaders` (monta os headers de requisição conforme o tipo, incluindo buscar um access token OAuth novo a cada chamada) e `mcpListTools`/`mcpCallTool` passam a receber o "server completo" em vez de só um token opcional. `save-mcp-server` valida os campos obrigatórios de cada tipo antes de gravar o segredo certo no Vault.

**Tech Stack:** PostgreSQL (migration), Deno (Edge Functions), React + TypeScript (frontend).

## Global Constraints

- Zero segredo em texto puro em qualquer lugar — sempre via Vault, decifrado só server-side.
- Só OAuth **Client Credentials** — sem Authorization Code, sem cache/refresh de token entre chamadas (busca um token novo a cada chamada MCP, mesmo princípio do handshake MCP em si).
- `save-mcp-server` continua restrita a `owner`/`admin`.
- Deploy manual via SSH (migration + `_shared/mcpClient.ts` + `save-mcp-server` + `mcp-discover-tools` + `flow-processor`) + frontend via git push/Easypanel.

---

### Task 1: Migration — `auth_type` e campos de OAuth em `mcp_servers`

**Files:**
- Create: `supabase/migrations/259_mcp_auth_methods.sql`

**Interfaces:**
- Produces: `mcp_servers.auth_type`/`oauth_token_url`/`oauth_client_id`/`oauth_scope` — consumidos pelas Tasks 3 e 4.

- [ ] **Step 1: Escrever a migration**

Crie `supabase/migrations/259_mcp_auth_methods.sql`:

```sql
-- Multiplos metodos de autenticacao pra servidores MCP: nenhum, bearer,
-- basic, headers customizados, OAuth client credentials.

ALTER TABLE public.mcp_servers
  ADD COLUMN IF NOT EXISTS auth_type text NOT NULL DEFAULT 'bearer'
    CHECK (auth_type IN ('none', 'bearer', 'basic', 'custom_headers', 'oauth_client_credentials')),
  ADD COLUMN IF NOT EXISTS oauth_token_url text,
  ADD COLUMN IF NOT EXISTS oauth_client_id text,
  ADD COLUMN IF NOT EXISTS oauth_scope text;

-- Backfill: servidores ja cadastrados (so tinham bearer/nenhum ate agora)
-- recebem o auth_type correto conforme se ja tem um secret guardado.
UPDATE public.mcp_servers SET auth_type = 'none' WHERE vault_secret_id IS NULL;

-- O default 'bearer' acima e so pra o ALTER TABLE nao falhar em linhas
-- existentes sem valor; daqui pra frente, todo INSERT novo deve informar
-- auth_type explicitamente (o codigo da Task 3 sempre envia), entao o
-- default vira 'none' (o mais seguro caso alguem esqueca de enviar).
ALTER TABLE public.mcp_servers ALTER COLUMN auth_type SET DEFAULT 'none';
```

- [ ] **Step 2: Confirmar contra o estado real da tabela**

Compare com `supabase/migrations/257_mcp_servers.sql` — confirme que `vault_secret_id` é o nome real da coluna usada pro backfill (não `vault_key`, que não existe mais nesta tabela nem em nenhuma outra do projeto).

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/259_mcp_auth_methods.sql
git commit -m "feat(db): adicionar auth_type e campos OAuth a mcp_servers"
```

---

### Task 2: `_shared/mcpClient.ts` — `buildAuthHeaders` e refatorar `mcpListTools`/`mcpCallTool`

**Files:**
- Modify: `supabase/functions/_shared/mcpClient.ts`
- Modify: `supabase/functions/_shared/mcpClient.test.ts`

**Interfaces:**
- Produces: `type McpServerAuth = { authType: 'none' | 'bearer' | 'basic' | 'custom_headers' | 'oauth_client_credentials'; secret?: string; oauthTokenUrl?: string; oauthClientId?: string; oauthScope?: string }`, `buildAuthHeaders(auth: McpServerAuth): Promise<Record<string, string>>`. `mcpListTools(url: string, auth: McpServerAuth): Promise<McpToolDef[]>` e `mcpCallTool(url: string, auth: McpServerAuth, toolName: string, args: Record<string, unknown>): Promise<McpContentBlock[]>` mudam de assinatura (antes recebiam `token?: string`) — consumidos pelas Tasks 3/4 (via `mcp-discover-tools`/`ai-agent-handler.ts`, que precisam ser atualizados na mesma tarefa que os chama).

- [ ] **Step 1: Escrever os testes de `buildAuthHeaders` (RED)**

Adicione ao final de `supabase/functions/_shared/mcpClient.test.ts` (arquivo já existe, com 5 testes de `parseJsonRpcResponse` — não remova nenhum):

```ts
import { buildAuthHeaders } from './mcpClient.ts'

Deno.test('buildAuthHeaders - none não adiciona nenhum header', async () => {
  const headers = await buildAuthHeaders({ authType: 'none' })
  assertEquals(headers, {})
})

Deno.test('buildAuthHeaders - bearer monta Authorization Bearer', async () => {
  const headers = await buildAuthHeaders({ authType: 'bearer', secret: 'meu-token' })
  assertEquals(headers, { Authorization: 'Bearer meu-token' })
})

Deno.test('buildAuthHeaders - basic codifica usuário:senha em base64', async () => {
  const headers = await buildAuthHeaders({ authType: 'basic', secret: 'user:pass' })
  assertEquals(headers, { Authorization: `Basic ${btoa('user:pass')}` })
})

Deno.test('buildAuthHeaders - custom_headers aplica todos os pares do JSON', async () => {
  const secret = JSON.stringify([{ name: 'X-Api-Key', value: 'abc123' }, { name: 'X-Client', value: 'dizpara' }])
  const headers = await buildAuthHeaders({ authType: 'custom_headers', secret })
  assertEquals(headers, { 'X-Api-Key': 'abc123', 'X-Client': 'dizpara' })
})

Deno.test('buildAuthHeaders - custom_headers sem secret retorna vazio', async () => {
  const headers = await buildAuthHeaders({ authType: 'custom_headers' })
  assertEquals(headers, {})
})
```

Adicione `assertEquals` já está importado no arquivo — confirme, não duplique o import.

- [ ] **Step 2: Rodar e confirmar falha**

Run: `deno test supabase/functions/_shared/mcpClient.test.ts`
Expected: FAIL — `buildAuthHeaders` não existe.

- [ ] **Step 3: Implementar `buildAuthHeaders` e refatorar o resto do arquivo**

Substitua o conteúdo completo de `supabase/functions/_shared/mcpClient.ts`:

```ts
// Cliente MCP (Model Context Protocol) minimo, sobre o transporte "Streamable
// HTTP": JSON-RPC 2.0 via POST, resposta em JSON puro ou em um unico evento
// SSE. Sem cache de sessao entre chamadas — cada chamada roda o handshake
// completo (initialize -> notifications/initialized -> tools/list|tools/call)
// do zero, coerente com uma Edge Function sem estado. Mesmo principio se
// aplica ao token OAuth (Task de auth): busca um novo a cada chamada.

export type McpToolDef = {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

export type McpContentBlock = {
  type: string
  text?: string
}

export type McpAuthType = 'none' | 'bearer' | 'basic' | 'custom_headers' | 'oauth_client_credentials'

export type McpServerAuth = {
  authType: McpAuthType
  secret?: string
  oauthTokenUrl?: string
  oauthClientId?: string
  oauthScope?: string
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

async function fetchOAuthAccessToken(auth: McpServerAuth): Promise<string> {
  if (!auth.secret || !auth.oauthTokenUrl || !auth.oauthClientId) {
    throw new Error('Configuração OAuth incompleta (token URL, client ID ou client secret ausente)')
  }
  const { client_secret } = JSON.parse(auth.secret) as { client_secret: string }
  const params = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: auth.oauthClientId,
    client_secret,
  })
  if (auth.oauthScope) params.set('scope', auth.oauthScope)

  const res = await fetch(auth.oauthTokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  })
  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`Erro ao obter access token OAuth: ${res.status} ${errBody.slice(0, 300)}`)
  }
  const data = await res.json() as { access_token: string }
  return data.access_token
}

export async function buildAuthHeaders(auth: McpServerAuth): Promise<Record<string, string>> {
  if (auth.authType === 'none') return {}

  if (auth.authType === 'bearer') {
    return auth.secret ? { Authorization: `Bearer ${auth.secret}` } : {}
  }

  if (auth.authType === 'basic') {
    return auth.secret ? { Authorization: `Basic ${btoa(auth.secret)}` } : {}
  }

  if (auth.authType === 'custom_headers') {
    if (!auth.secret) return {}
    const pairs = JSON.parse(auth.secret) as Array<{ name: string; value: string }>
    const headers: Record<string, string> = {}
    for (const pair of pairs) headers[pair.name] = pair.value
    return headers
  }

  // oauth_client_credentials
  const accessToken = await fetchOAuthAccessToken(auth)
  return { Authorization: `Bearer ${accessToken}` }
}

async function mcpRequest(
  url: string,
  authHeaders: Record<string, string>,
  method: string,
  params: unknown,
  id: number | null,
  sessionId?: string,
): Promise<{ result?: unknown; sessionId?: string }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream',
    ...authHeaders,
  }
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

async function mcpHandshake(url: string, authHeaders: Record<string, string>): Promise<string | undefined> {
  const initResult = await mcpRequest(url, authHeaders, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'DizPara', version: '1.0.0' },
  }, 1)
  const sessionId = initResult.sessionId
  await mcpRequest(url, authHeaders, 'notifications/initialized', {}, null, sessionId)
  return sessionId
}

export async function mcpListTools(url: string, auth: McpServerAuth): Promise<McpToolDef[]> {
  const authHeaders = await buildAuthHeaders(auth)
  const sessionId = await mcpHandshake(url, authHeaders)
  const { result } = await mcpRequest(url, authHeaders, 'tools/list', {}, 2, sessionId)
  const tools = (result as { tools?: McpToolDef[] } | undefined)?.tools ?? []
  return tools
}

export async function mcpCallTool(
  url: string,
  auth: McpServerAuth,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpContentBlock[]> {
  const authHeaders = await buildAuthHeaders(auth)
  const sessionId = await mcpHandshake(url, authHeaders)
  const { result } = await mcpRequest(url, authHeaders, 'tools/call', { name: toolName, arguments: args }, 2, sessionId)
  const content = (result as { content?: McpContentBlock[] } | undefined)?.content ?? []
  return content
}
```

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `deno test supabase/functions/_shared/mcpClient.test.ts`
Expected: `ok | 10 passed | 0 failed` (5 testes já existentes de `parseJsonRpcResponse` + 5 novos de `buildAuthHeaders`).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/mcpClient.ts supabase/functions/_shared/mcpClient.test.ts
git commit -m "feat(mcp): buildAuthHeaders com 5 metodos de autenticacao"
```

---

### Task 3: `save-mcp-server` — validação por tipo e gravação do segredo certo

**Files:**
- Create: `supabase/functions/save-mcp-server/authValidation.ts`
- Create: `supabase/functions/save-mcp-server/authValidation.test.ts`
- Modify: `supabase/functions/save-mcp-server/index.ts`

**Interfaces:**
- Produces: `type AuthType`, `type AuthFields`, `validateAuthFields(fields: AuthFields): { valid: boolean; error?: string }`, `buildVaultSecretValue(fields: AuthFields): string | null` — consumidos só dentro de `index.ts` desta mesma tarefa.

- [ ] **Step 1: Escrever os testes de validação (RED)**

Crie `supabase/functions/save-mcp-server/authValidation.test.ts`:

```ts
import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { validateAuthFields, buildVaultSecretValue } from './authValidation.ts'

Deno.test('validateAuthFields - none é sempre válido', () => {
  assertEquals(validateAuthFields({ auth_type: 'none' }), { valid: true })
})

Deno.test('validateAuthFields - bearer exige token', () => {
  assertEquals(validateAuthFields({ auth_type: 'bearer' }).valid, false)
  assertEquals(validateAuthFields({ auth_type: 'bearer', bearer_token: 'abc' }).valid, true)
})

Deno.test('validateAuthFields - basic exige usuário e senha', () => {
  assertEquals(validateAuthFields({ auth_type: 'basic', basic_username: 'joao' }).valid, false)
  assertEquals(validateAuthFields({ auth_type: 'basic', basic_username: 'joao', basic_password: '123' }).valid, true)
})

Deno.test('validateAuthFields - custom_headers exige ao menos 1 par válido', () => {
  assertEquals(validateAuthFields({ auth_type: 'custom_headers', custom_headers: [] }).valid, false)
  assertEquals(validateAuthFields({ auth_type: 'custom_headers', custom_headers: [{ name: '', value: 'x' }] }).valid, false)
  assertEquals(validateAuthFields({ auth_type: 'custom_headers', custom_headers: [{ name: 'X-Key', value: 'x' }] }).valid, true)
})

Deno.test('validateAuthFields - oauth_client_credentials exige token_url, client_id e client_secret', () => {
  assertEquals(validateAuthFields({ auth_type: 'oauth_client_credentials', oauth_client_id: 'id' }).valid, false)
  assertEquals(validateAuthFields({
    auth_type: 'oauth_client_credentials',
    oauth_token_url: 'https://auth.example.com/token',
    oauth_client_id: 'id',
    oauth_client_secret: 'secret',
  }).valid, true)
})

Deno.test('buildVaultSecretValue - none não gera segredo', () => {
  assertEquals(buildVaultSecretValue({ auth_type: 'none' }), null)
})

Deno.test('buildVaultSecretValue - basic concatena usuário:senha', () => {
  assertEquals(buildVaultSecretValue({ auth_type: 'basic', basic_username: 'joao', basic_password: '123' }), 'joao:123')
})

Deno.test('buildVaultSecretValue - custom_headers serializa a lista em JSON', () => {
  const value = buildVaultSecretValue({ auth_type: 'custom_headers', custom_headers: [{ name: 'X-Key', value: 'abc' }] })
  assertEquals(value, JSON.stringify([{ name: 'X-Key', value: 'abc' }]))
})

Deno.test('buildVaultSecretValue - oauth_client_credentials serializa só o client_secret', () => {
  const value = buildVaultSecretValue({ auth_type: 'oauth_client_credentials', oauth_client_secret: 'shh' })
  assertEquals(value, JSON.stringify({ client_secret: 'shh' }))
})
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `deno test supabase/functions/save-mcp-server/authValidation.test.ts`
Expected: FAIL — `authValidation.ts` não existe.

- [ ] **Step 3: Implementar `authValidation.ts`**

Crie `supabase/functions/save-mcp-server/authValidation.ts`:

```ts
export type AuthType = 'none' | 'bearer' | 'basic' | 'custom_headers' | 'oauth_client_credentials'

export type AuthFields = {
  auth_type: AuthType
  bearer_token?: string
  basic_username?: string
  basic_password?: string
  custom_headers?: Array<{ name: string; value: string }>
  oauth_client_id?: string
  oauth_client_secret?: string
  oauth_token_url?: string
  oauth_scope?: string
}

export function validateAuthFields(fields: AuthFields): { valid: boolean; error?: string } {
  if (fields.auth_type === 'none') return { valid: true }

  if (fields.auth_type === 'bearer') {
    if (!fields.bearer_token?.trim()) return { valid: false, error: 'Informe o token de autenticação' }
    return { valid: true }
  }

  if (fields.auth_type === 'basic') {
    if (!fields.basic_username?.trim() || !fields.basic_password?.trim()) {
      return { valid: false, error: 'Informe usuário e senha' }
    }
    return { valid: true }
  }

  if (fields.auth_type === 'custom_headers') {
    const hasValidPair = (fields.custom_headers ?? []).some((h) => h.name.trim() && h.value.trim())
    if (!hasValidPair) return { valid: false, error: 'Informe pelo menos um header válido (nome e valor)' }
    return { valid: true }
  }

  // oauth_client_credentials
  if (!fields.oauth_token_url?.trim() || !fields.oauth_client_id?.trim() || !fields.oauth_client_secret?.trim()) {
    return { valid: false, error: 'Informe Token URL, Client ID e Client Secret' }
  }
  return { valid: true }
}

export function buildVaultSecretValue(fields: AuthFields): string | null {
  if (fields.auth_type === 'none') return null
  if (fields.auth_type === 'bearer') return fields.bearer_token ?? null
  if (fields.auth_type === 'basic') return `${fields.basic_username}:${fields.basic_password}`
  if (fields.auth_type === 'custom_headers') return JSON.stringify(fields.custom_headers ?? [])
  return JSON.stringify({ client_secret: fields.oauth_client_secret })
}
```

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `deno test supabase/functions/save-mcp-server/authValidation.test.ts`
Expected: `ok | 9 passed | 0 failed`

- [ ] **Step 5: Reescrever `index.ts` pra usar as novas funções**

Substitua o conteúdo completo de `supabase/functions/save-mcp-server/index.ts`:

```ts
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { validateAuthFields, buildVaultSecretValue, type AuthFields } from './authValidation.ts'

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

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Payload JSON inválido' }, 400, origin)
  }

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const url = typeof body.url === 'string' ? body.url.trim() : ''
  const authType = typeof body.auth_type === 'string' ? body.auth_type : 'none'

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

  const authFields: AuthFields = {
    auth_type: authType as AuthFields['auth_type'],
    bearer_token: typeof body.bearer_token === 'string' ? body.bearer_token : undefined,
    basic_username: typeof body.basic_username === 'string' ? body.basic_username : undefined,
    basic_password: typeof body.basic_password === 'string' ? body.basic_password : undefined,
    custom_headers: Array.isArray(body.custom_headers) ? body.custom_headers : undefined,
    oauth_client_id: typeof body.oauth_client_id === 'string' ? body.oauth_client_id : undefined,
    oauth_client_secret: typeof body.oauth_client_secret === 'string' ? body.oauth_client_secret : undefined,
    oauth_token_url: typeof body.oauth_token_url === 'string' ? body.oauth_token_url : undefined,
    oauth_scope: typeof body.oauth_scope === 'string' ? body.oauth_scope : undefined,
  }

  const validation = validateAuthFields(authFields)
  if (!validation.valid) return json({ error: validation.error }, 400, origin)

  const secretValue = buildVaultSecretValue(authFields)

  let vaultSecretId: string | null = null
  if (secretValue) {
    const vaultSecretName = `mcp_${orgId}_${Date.now()}`
    const { data: secretId, error: vaultErr } = await supabase
      .rpc('create_ai_vault_secret', {
        p_secret: secretValue,
        p_name: vaultSecretName,
        p_description: `MCP server auth (${authType}): ${name} — org ${orgId}`,
      })
    if (vaultErr || !secretId) {
      console.error('[save-mcp-server] vault error:', vaultErr?.message)
      return json({ error: 'Erro ao armazenar as credenciais de autenticação' }, 500, origin)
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
      auth_type: authType,
      vault_secret_id: vaultSecretId,
      oauth_token_url: authFields.oauth_token_url ?? null,
      oauth_client_id: authFields.oauth_client_id ?? null,
      oauth_scope: authFields.oauth_scope ?? null,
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

- [ ] **Step 6: Verificar tipos**

Run: `deno check supabase/functions/save-mcp-server/index.ts supabase/functions/save-mcp-server/authValidation.ts`
Expected: sem erros.

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/save-mcp-server/
git commit -m "feat(mcp): 5 metodos de autenticacao no cadastro de servidor"
```

---

### Task 4: `mcp-discover-tools` e `flow-processor` — consumir o server completo

**Files:**
- Modify: `supabase/functions/mcp-discover-tools/index.ts`
- Modify: `supabase/functions/flow-processor/ai-agent-handler.ts`

**Interfaces:**
- Consumes: `mcpListTools`, `mcpCallTool`, `type McpServerAuth` (Task 2, assinaturas já mudadas).
- Produces: nenhuma interface nova consumida por outra tarefa.

- [ ] **Step 1: Atualizar `mcp-discover-tools/index.ts`**

Localize o bloco:

```ts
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
```

Troque por:

```ts
  const { data: server, error: serverErr } = await supabase
    .from('mcp_servers')
    .select('id, url, auth_type, oauth_token_url, oauth_client_id, oauth_scope')
    .eq('id', serverId)
    .eq('org_id', orgId)
    .single()
  if (serverErr || !server) return json({ error: 'Servidor MCP não encontrado para esta organização' }, 404, origin)

  const { data: keyData } = await supabase.rpc('get_mcp_server_key', {
    p_server_id: serverId,
    p_org_id: orgId,
  })
  const auth: McpServerAuth = {
    authType: server.auth_type as McpServerAuth['authType'],
    secret: keyData ? (keyData as string) : undefined,
    oauthTokenUrl: server.oauth_token_url ?? undefined,
    oauthClientId: server.oauth_client_id ?? undefined,
    oauthScope: server.oauth_scope ?? undefined,
  }

  try {
    const tools = await mcpListTools(server.url, auth)
    return json({ tools }, 200, origin)
  } catch (err) {
```

Atualize o import no topo do arquivo:

```ts
import { mcpListTools, type McpServerAuth } from '../_shared/mcpClient.ts'
```

- [ ] **Step 2: Atualizar `executeMcpTool` em `ai-agent-handler.ts`**

Localize `export async function executeMcpTool`:

```ts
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

Troque por:

```ts
export async function executeMcpTool(
  tool: McpToolNode,
  toolArgs: Record<string, unknown>,
  supabase: ReturnType<typeof createClient>,
  orgId: string,
): Promise<string> {
  try {
    const { data: server, error: serverErr } = await supabase
      .from('mcp_servers')
      .select('url, auth_type, oauth_token_url, oauth_client_id, oauth_scope')
      .eq('id', tool.payload.mcp_server_id)
      .eq('org_id', orgId)
      .single()
    if (serverErr || !server) return JSON.stringify({ error: 'Servidor MCP não encontrado' })

    const { data: keyData } = await supabase.rpc('get_mcp_server_key', {
      p_server_id: tool.payload.mcp_server_id,
      p_org_id: orgId,
    })
    const auth: McpServerAuth = {
      authType: server.auth_type as McpServerAuth['authType'],
      secret: keyData ? (keyData as string) : undefined,
      oauthTokenUrl: server.oauth_token_url ?? undefined,
      oauthClientId: server.oauth_client_id ?? undefined,
      oauthScope: server.oauth_scope ?? undefined,
    }

    const content = await mcpCallTool(server.url, auth, tool.payload.mcp_tool_name, toolArgs)
    return JSON.stringify({ result: formatMcpToolResult(content) })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return JSON.stringify({ error: msg })
  }
}
```

Atualize o import no topo do arquivo (linha `import { mcpCallTool } from '../_shared/mcpClient.ts'`):

```ts
import { mcpCallTool, type McpServerAuth } from '../_shared/mcpClient.ts'
```

- [ ] **Step 3: Verificar tipos e rodar testes**

Run: `deno check supabase/functions/mcp-discover-tools/index.ts`
Expected: sem erros.

Run: `deno test --no-check supabase/functions/flow-processor/mathEval.test.ts supabase/functions/flow-processor/knowledgeBaseFormat.test.ts supabase/functions/flow-processor/mcpToolFormat.test.ts`
Expected: `10 passed`, `3 passed`, `8 passed` — nenhuma suíte já existente pode ter sido afetada.

Run: `deno check supabase/functions/flow-processor/ai-agent-handler.ts supabase/functions/flow-processor/index.ts`
Expected: nenhum erro novo além dos já pré-existentes (compare a contagem antes/depois via `git stash`/`git stash pop`).

- [ ] **Step 4: Commit**

```bash
git add supabase/functions/mcp-discover-tools/index.ts supabase/functions/flow-processor/ai-agent-handler.ts
git commit -m "feat(mcp): consumir o servidor completo (auth_type + campos OAuth) na descoberta e execucao"
```

---

### Task 5: Frontend — 5 opções de autenticação no formulário de servidor

**Files:**
- Modify: `src/components/features/flow-editor/McpToolConfigPanel.tsx`

**Interfaces:**
- Consumes: nenhuma interface de tarefas anteriores (frontend não importa `_shared/mcpClient.ts`); chama o endpoint HTTP da Task 3 com um payload novo.
- Produces: nenhuma interface consumida por outra tarefa.

- [ ] **Step 1: Reescrever o formulário de servidor**

Substitua o conteúdo completo de `src/components/features/flow-editor/McpToolConfigPanel.tsx`:

```tsx
import { useState, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Eye, EyeSlash, Lock, Plus, X } from '@phosphor-icons/react'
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
type AuthType = 'none' | 'bearer' | 'basic' | 'custom_headers' | 'oauth_client_credentials'

const AUTH_TYPES: Array<{ key: AuthType; label: string }> = [
  { key: 'none', label: 'Sem autenticação' },
  { key: 'bearer', label: 'Bearer token' },
  { key: 'basic', label: 'Basic' },
  { key: 'custom_headers', label: 'Headers custom' },
  { key: 'oauth_client_credentials', label: 'OAuth' },
]

export function McpToolConfigPanel({ nodeId, payload, orgId, onChangeData }: Props) {
  const [showAddServer, setShowAddServer] = useState(false)
  const [serverName, setServerName] = useState('')
  const [serverUrl, setServerUrl] = useState('')
  const [authType, setAuthType] = useState<AuthType>('none')

  const [bearerToken, setBearerToken] = useState('')
  const [bearerVisible, setBearerVisible] = useState(false)
  const [basicUsername, setBasicUsername] = useState('')
  const [basicPassword, setBasicPassword] = useState('')
  const [basicPasswordVisible, setBasicPasswordVisible] = useState(false)
  const [customHeaders, setCustomHeaders] = useState<Array<{ name: string; value: string }>>([{ name: '', value: '' }])
  const [oauthClientId, setOauthClientId] = useState('')
  const [oauthClientSecret, setOauthClientSecret] = useState('')
  const [oauthSecretVisible, setOauthSecretVisible] = useState(false)
  const [oauthTokenUrl, setOauthTokenUrl] = useState('')
  const [oauthScope, setOauthScope] = useState('')

  const [savingServer, setSavingServer] = useState(false)

  const [tools, setTools] = useState<McpTool[]>([])
  const [discovering, setDiscovering] = useState(false)
  const [discoverError, setDiscoverError] = useState('')

  useEffect(() => {
    if (payload.mcp_server_id) {
      discoverTools(payload.mcp_server_id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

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

  function addCustomHeaderRow() {
    setCustomHeaders((rows) => [...rows, { name: '', value: '' }])
  }

  function removeCustomHeaderRow(index: number) {
    setCustomHeaders((rows) => rows.filter((_, i) => i !== index))
  }

  function updateCustomHeaderRow(index: number, field: 'name' | 'value', value: string) {
    setCustomHeaders((rows) => rows.map((row, i) => (i === index ? { ...row, [field]: value } : row)))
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
      const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string
      const res = await fetch(`${SUPABASE_URL}/functions/v1/save-mcp-server`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: serverName.trim(),
          url: serverUrl.trim(),
          auth_type: authType,
          bearer_token: bearerToken,
          basic_username: basicUsername,
          basic_password: basicPassword,
          custom_headers: customHeaders.filter((h) => h.name.trim() && h.value.trim()),
          oauth_client_id: oauthClientId,
          oauth_client_secret: oauthClientSecret,
          oauth_token_url: oauthTokenUrl,
          oauth_scope: oauthScope,
        }),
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
      setAuthType('none')
      setBearerToken('')
      setBasicUsername('')
      setBasicPassword('')
      setCustomHeaders([{ name: '', value: '' }])
      setOauthClientId('')
      setOauthClientSecret('')
      setOauthTokenUrl('')
      setOauthScope('')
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
              <label className={labelCls}>Autenticação</label>
              <div className="flex flex-wrap gap-1">
                {AUTH_TYPES.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setAuthType(t.key)}
                    className={`text-[11px] px-2.5 py-1 rounded-md border transition-colors ${
                      authType === t.key
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            {authType === 'none' && (
              <p className="text-[11px] text-slate-400">Endpoint público — não envia credencial.</p>
            )}

            {authType === 'bearer' && (
              <div className={fieldCls}>
                <label className={labelCls}>Token</label>
                <div className="relative">
                  <input
                    className={`${inputCls} pr-10`}
                    type={bearerVisible ? 'text' : 'password'}
                    value={bearerToken}
                    onChange={(e) => setBearerToken(e.target.value)}
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => setBearerVisible((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    aria-label={bearerVisible ? 'Ocultar token' : 'Mostrar token'}
                  >
                    {bearerVisible ? <EyeSlash size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>
            )}

            {authType === 'basic' && (
              <>
                <div className={fieldCls}>
                  <label className={labelCls}>Usuário</label>
                  <input className={inputCls} type="text" value={basicUsername} onChange={(e) => setBasicUsername(e.target.value)} />
                </div>
                <div className={fieldCls}>
                  <label className={labelCls}>Senha</label>
                  <div className="relative">
                    <input
                      className={`${inputCls} pr-10`}
                      type={basicPasswordVisible ? 'text' : 'password'}
                      value={basicPassword}
                      onChange={(e) => setBasicPassword(e.target.value)}
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      onClick={() => setBasicPasswordVisible((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      aria-label={basicPasswordVisible ? 'Ocultar senha' : 'Mostrar senha'}
                    >
                      {basicPasswordVisible ? <EyeSlash size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>
              </>
            )}

            {authType === 'custom_headers' && (
              <div className={fieldCls}>
                <label className={labelCls}>Headers</label>
                <div className="flex flex-col gap-1.5">
                  {customHeaders.map((row, i) => (
                    <div key={i} className="flex gap-1.5">
                      <input
                        className={inputCls}
                        type="text"
                        placeholder="Nome (ex.: X-Api-Key)"
                        value={row.name}
                        onChange={(e) => updateCustomHeaderRow(i, 'name', e.target.value)}
                      />
                      <input
                        className={inputCls}
                        type="text"
                        placeholder="Valor"
                        value={row.value}
                        onChange={(e) => updateCustomHeaderRow(i, 'value', e.target.value)}
                      />
                      <button
                        type="button"
                        onClick={() => removeCustomHeaderRow(i)}
                        className="text-slate-400 hover:text-red-600 px-1"
                        aria-label="Remover header"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={addCustomHeaderRow}
                  className="mt-1.5 flex items-center gap-1 text-[11px] text-blue-600 hover:text-blue-800 self-start"
                >
                  <Plus size={12} /> Adicionar header
                </button>
              </div>
            )}

            {authType === 'oauth_client_credentials' && (
              <>
                <div className={fieldCls}>
                  <label className={labelCls}>Client ID</label>
                  <input className={inputCls} type="text" value={oauthClientId} onChange={(e) => setOauthClientId(e.target.value)} />
                </div>
                <div className={fieldCls}>
                  <label className={labelCls}>Client Secret</label>
                  <div className="relative">
                    <input
                      className={`${inputCls} pr-10`}
                      type={oauthSecretVisible ? 'text' : 'password'}
                      value={oauthClientSecret}
                      onChange={(e) => setOauthClientSecret(e.target.value)}
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      onClick={() => setOauthSecretVisible((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      aria-label={oauthSecretVisible ? 'Ocultar client secret' : 'Mostrar client secret'}
                    >
                      {oauthSecretVisible ? <EyeSlash size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>
                <div className={fieldCls}>
                  <label className={labelCls}>Token URL</label>
                  <input className={inputCls} type="text" placeholder="https://…/oauth/token" value={oauthTokenUrl} onChange={(e) => setOauthTokenUrl(e.target.value)} />
                </div>
                <div className={fieldCls}>
                  <label className={labelCls}>Scope (opcional)</label>
                  <input className={inputCls} type="text" value={oauthScope} onChange={(e) => setOauthScope(e.target.value)} />
                </div>
              </>
            )}

            {authType !== 'none' && (
              <p className="flex items-center gap-1 mt-1 text-[11px] text-slate-400">
                <Lock size={11} />
                Credenciais armazenadas com segurança (Vault). Nunca aparecem nos logs.
              </p>
            )}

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

- [ ] **Step 2: Rodar build+testes**

Run: `npx tsc --noEmit && npm run test && npm run build`
Expected: tudo verde (mesma suíte de testes reais já existente, sem regressões).

- [ ] **Step 3: Commit**

```bash
git add src/components/features/flow-editor/McpToolConfigPanel.tsx
git commit -m "feat(fluxos-plus): 5 opcoes de autenticacao no formulario de servidor MCP"
```

---

### Task 6: Deploy manual guiado

**Files:** nenhum (tarefa operacional).

- [ ] **Step 1: Migration**

Copiar `supabase/migrations/259_mcp_auth_methods.sql` pro servidor via SFTP, rodar via `docker exec -i dizpara_supabase-db-1 psql -U postgres -d postgres < arquivo.sql`, confirmar sem erros. Rodar `\d public.mcp_servers` pra confirmar `auth_type`/`oauth_token_url`/`oauth_client_id`/`oauth_scope`, e `SELECT id, auth_type, vault_secret_id FROM mcp_servers;` pra confirmar o backfill (servidores com `vault_secret_id` preenchido devem ter `auth_type = 'bearer'`, os demais `'none'`).

- [ ] **Step 2: Deploy das Edge Functions**

Copiar `_shared/mcpClient.ts`, `save-mcp-server/{index.ts,authValidation.ts}`, `mcp-discover-tools/index.ts`, e os arquivos atualizados de `flow-processor` pro servidor via SFTP, reiniciar o container `functions`, confirmar `running`, grep nos logs por erros de import.

- [ ] **Step 3: Smoke test de boot**

`curl -s -i -X POST https://supabase.vnone.com.br/functions/v1/save-mcp-server` e `curl -s -i -X POST https://supabase.vnone.com.br/functions/v1/mcp-discover-tools` (sem JWT) — esperado `401 Unauthorized` em ambos. Mesmo teste pro `flow-processor`.

- [ ] **Step 4: Deploy do frontend**

`git push origin main`, "Implantar" no `dizpara-front` do Easypanel, confirmar `Success` no log e `https://dizpara.com/` respondendo 200.

- [ ] **Step 5: Teste manual funcional**

Cadastrar um servidor de teste com cada um dos 5 métodos de autenticação (usando um servidor MCP de teste real, ou pelo menos confirmando que o cadastro salva corretamente e a descoberta de ferramentas não quebra — mesmo que o servidor de teste específico só suporte 1 ou 2 dos métodos, confirmar visualmente que os 5 formulários renderizam e validam certo).

- [ ] **Step 6: Atualizar o ledger**

Registrar em `.superpowers/sdd/progress.md` a conclusão dos múltiplos métodos de autenticação na ferramenta MCP.
