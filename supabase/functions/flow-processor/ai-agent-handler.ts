// supabase/functions/flow-processor/ai-agent-handler.ts
// ISOLATION: history keyed on (org_id, flow_id, node_id, lead_id) —
// different nodes NEVER share history, even in the same flow with the same lead.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { mcpCallTool, type McpServerAuth } from '../_shared/mcpClient.ts'
import { embedTexts, type EmbeddingProvider } from '../_shared/embeddings.ts'
import { isPublicHttpUrlResolved } from '../_shared/evolution.ts'

export type AiMessage = { role: 'user' | 'assistant'; content: string }

// ============================================================
// HTTP Tool types
// ============================================================

type KV = { key: string; value: string }

export type HttpToolPayload = {
  tool_name?: string
  tool_description?: string
  url?: string
  method?: string
  headers_kv?: KV[]
  query_params?: KV[]
  body_type?: 'none' | 'json' | 'form'
  body_json?: string
  body_form?: KV[]
  auth_mode?: 'none' | 'bearer' | 'basic' | 'api_key_header' | 'api_key_query'
  // Fase 26.6: segredo real vive no Vault (http_tool_credentials, migration
  // 415), referenciado por este id. auth_token/auth_password/auth_key_value
  // seguem tipados só pra ler fluxos antigos ainda não migrados.
  auth_credential_id?: string
  auth_token?: string
  auth_username?: string
  auth_password?: string
  auth_key_name?: string
  auth_key_value?: string
  timeout_sec?: number
}

export type HttpToolNode = {
  id: string
  type: 'http_tool'
  payload: HttpToolPayload
}

// ============================================================
// SSRF protection — mirrors the blocklist in index.ts
// Duplicated intentionally so the handler is self-contained.
// ============================================================

const TOOL_SSRF_BLOCKED_HOSTNAMES = new Set([
  'localhost', 'metadata.google.internal', '0.0.0.0', '::1', '::',
])
const TOOL_SSRF_BLOCKED_PATTERNS = [
  /^127\./,
  /^0\./,
  /^10\./,
  /^172\.(1[6-9]|2[0-9]|3[01])\./,
  /^192\.168\./,
  /^169\.254\./,
  /^::1$/,           // IPv6 loopback
  /^::$/,            // IPv6 all-zeros
  /^fc[0-9a-f]{2}:/i, // ULA fc00::/7
  /^fd[0-9a-f]{2}:/i, // ULA fd00::/7
  /^fe80:/i,         // link-local
  /^::ffff:/i,       // IPv4-mapped IPv6
]

function isToolSsrfBlocked(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return true
  try {
    const { hostname } = new URL(url)
    // Fase 4a da mega-auditoria (ALTO): URL.hostname bracketa IPv6
    // (new URL('http://[::1]/').hostname === '[::1]', não '::1') — sem tirar
    // os colchetes, TODAS as regexes/set de IPv6 abaixo nunca batiam contra
    // o hostname real, deixando ::1, ::ffff:127.0.0.1, fe80::1 etc. passarem
    // direto. Mesmo bug já corrigido em _shared/evolution.ts::isPublicHttpUrl
    // (comentário lá documenta a descoberta original) — nunca tinha sido
    // propagado pra esta cópia paralela.
    const h = hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if (TOOL_SSRF_BLOCKED_HOSTNAMES.has(h)) return true
    return TOOL_SSRF_BLOCKED_PATTERNS.some(r => r.test(h))
  } catch {
    return true
  }
}

// ============================================================
// HTTP tool execution
// Credentials are NEVER logged — only sanitized output is returned.
// Retries up to MAX_RETRIES times on 429/5xx/network errors.
// ============================================================

const TOOL_MAX_RETRIES = 3
const TOOL_RETRY_DELAYS_MS = [1000, 2000, 4000]
const TOOL_RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504])

// Fase 25.1 (Ultimate Code Review — ALTO): o timeout do nó ai_agent
// (timeout_sec, ver `signal` em callAiProvider) só era passado pra
// fetchAiProviderWithRetry — executeHttpTool/executeMcpTool/
// executeKnowledgeBaseTool criam seus próprios AbortControllers/timeouts
// internos, surdos ao deadline do nó. Um nó com timeout_sec:30 e 3
// http_tools de 30s cada, cada uma com seu próprio retry (até 4 tentativas
// + backoff), somava ~381s de orçamento REAL — 10x o declarado. Estourava
// o wall-clock da Edge Function, o isolate morria e o run ficava presa em
// 'running' pra sempre (finalizeRun nunca rodava).
//
// Fix: corrida contra o signal externo — se o deadline do nó estourar
// enquanto uma tool está em voo, o CALLER para de esperar imediatamente
// (a promise interna da tool pode continuar rodando em segundo plano até
// seu próprio timeout menor, mas isso não bloqueia mais o nó além do
// timeout_sec configurado).
export function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v) },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e) },
    )
  })
}

// Fase 26.6 (ALTO): resolve o segredo real (Vault, via auth_credential_id)
// em vez de ler auth_token/auth_password/auth_key_value em texto puro do
// payload. Fluxos antigos ainda não migrados (sem auth_credential_id) caem
// no fallback legado — nunca quebra uma integração já configurada.
async function resolveHttpToolSecret(
  supabase: SupabaseClient,
  orgId: string,
  payload: HttpToolPayload,
): Promise<string | null> {
  if (payload.auth_credential_id) {
    const { data, error } = await supabase.rpc('get_http_tool_credential_secret', {
      p_credential_id: payload.auth_credential_id, p_org_id: orgId,
    })
    if (error) { console.error('[executeHttpTool] falha ao resolver credencial:', error.message); return null }
    return typeof data === 'string' ? data : null
  }
  if (payload.auth_mode === 'bearer') return payload.auth_token ?? null
  if (payload.auth_mode === 'basic') return payload.auth_password ?? null
  if (payload.auth_mode === 'api_key_header' || payload.auth_mode === 'api_key_query') return payload.auth_key_value ?? null
  return null
}

async function executeHttpTool(
  tool: HttpToolNode,
  toolArgs: Record<string, unknown>,
  supabase: SupabaseClient,
  orgId: string,
): Promise<string> {
  const p = tool.payload
  const rawUrl = p.url ?? ''

  if (!rawUrl || isToolSsrfBlocked(rawUrl)) {
    return JSON.stringify({ error: 'URL inválida ou bloqueada por segurança (SSRF)' })
  }
  // Fase 4a da mega-auditoria (ALTO): a checagem acima só olha o hostname
  // literal, cega a um domínio que RESOLVE pra IP interno. Camada adicional que
  // resolve de verdade e exige IP público (mesma regra do cadastro da API/MCP).
  // Reduz a janela de DNS rebinding, mas NÃO a elimina: o fetch resolve o nome
  // de novo, e um DNS que alterna entre a checagem e a conexão ainda passa.
  if (!(await isPublicHttpUrlResolved(rawUrl))) {
    return JSON.stringify({ error: 'URL inválida ou bloqueada por segurança (SSRF)' })
  }

  const method = (p.method ?? 'GET').toUpperCase()
  const timeoutSec = Math.min(Math.max(Number(p.timeout_sec ?? 10), 1), 30)

  // Build URL, headers and body once — retry only the fetch call.
  let urlObj: URL
  try {
    urlObj = new URL(rawUrl)
  } catch {
    return JSON.stringify({ error: 'URL malformada' })
  }

  // Static query params from config
  for (const { key, value } of (p.query_params ?? [])) {
    if (key) urlObj.searchParams.set(key, value)
  }

  // Dynamic query params from AI (additive — config values take precedence on conflict)
  const dynParams = (toolArgs.query_params ?? {}) as Record<string, string>
  for (const [k, v] of Object.entries(dynParams)) {
    if (k && typeof v === 'string' && !urlObj.searchParams.has(k)) {
      urlObj.searchParams.set(k, v)
    }
  }

  const authMode = p.auth_mode ?? 'none'
  let resolvedSecret = authMode === 'none' ? null : await resolveHttpToolSecret(supabase, orgId, p)
  if (resolvedSecret && /[\r\n\0]/.test(resolvedSecret)) {
    resolvedSecret = null
  }
  if (authMode === 'api_key_query' && p.auth_key_name) {
    urlObj.searchParams.set(p.auth_key_name, resolvedSecret ?? '')
  }

  // Fase 25.5 (MÉDIO): o nó action/http (index.ts) já sanitiza CRLF em
  // headers antes de montar a requisição — este tool (usado pelo agente de
  // IA) não tinha a mesma trava. Header com \r\n embutido (copiado de algum
  // lugar com caractere invisível, por exemplo) pode injetar headers extras
  // ou dividir a requisição. Valida ANTES do loop de retry — sem isso, um
  // header inválido fazia o fetch lançar e o catch retentava 3x com o MESMO
  // header quebrado, gastando todo o orçamento de tentativas à toa.
  if (/[\r\n\0]/.test(p.url ?? '')) {
    return JSON.stringify({ error: 'URL inválida: caracteres de controle proibidos' })
  }
  for (const { key, value } of (p.headers_kv ?? [])) {
    if (key && /[\r\n\0]/.test(key + value)) {
      return JSON.stringify({ error: `Header inválido ("${key}"): caracteres de controle proibidos` })
    }
  }

  // Build headers
  const headers: Record<string, string> = { 'User-Agent': 'DizPara-FlowProcessor/1.0' }
  for (const { key, value } of (p.headers_kv ?? [])) {
    if (key) headers[key] = value
  }
  if (authMode === 'bearer' && resolvedSecret) {
    headers['Authorization'] = `Bearer ${resolvedSecret}`
  } else if (authMode === 'basic' && p.auth_username) {
    headers['Authorization'] = `Basic ${btoa(`${p.auth_username}:${resolvedSecret ?? ''}`)}`
  } else if (authMode === 'api_key_header' && p.auth_key_name) {
    headers[p.auth_key_name] = resolvedSecret ?? ''
  }

  // Build body — AI-provided body takes priority over static body.
  // The AI may return body as a string or as an object (both valid per JSON schema).
  let body: string | undefined
  if (['POST', 'PUT', 'PATCH'].includes(method)) {
    if (toolArgs.body) {
      body = typeof toolArgs.body === 'string' ? toolArgs.body : JSON.stringify(toolArgs.body)
    } else if (p.body_type === 'json' && p.body_json) {
      body = p.body_json
    } else if (p.body_type === 'form' && p.body_form?.length) {
      const form = new URLSearchParams()
      for (const { key, value } of p.body_form) {
        if (key) form.set(key, value)
      }
      headers['Content-Type'] = 'application/x-www-form-urlencoded'
      body = form.toString()
    }
    if (body !== undefined && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json'
    }
  }

  const finalUrl = urlObj.toString()
  let lastError = ''

  for (let attempt = 0; attempt <= TOOL_MAX_RETRIES; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutSec * 1000)
    try {
      const resp = await fetch(finalUrl, { method, headers, body, signal: controller.signal, redirect: 'manual' })
      clearTimeout(timer)

      if (resp.type === 'opaqueredirect') {
        return JSON.stringify({ error: 'SSRF blocked: redirect não permitido' })
      }

      if (TOOL_RETRYABLE_STATUSES.has(resp.status) && attempt < TOOL_MAX_RETRIES) {
        lastError = `HTTP ${resp.status}`
        await new Promise<void>(r => setTimeout(r, TOOL_RETRY_DELAYS_MS[attempt]))
        continue
      }

      const respText = await resp.text()
      const truncated = respText.length > 2000 ? respText.slice(0, 2000) + '…' : respText
      const result: Record<string, unknown> = { status: resp.status, ok: resp.ok, body: truncated }
      if (attempt > 0) result.retries = attempt
      return JSON.stringify(result)
    } catch (err) {
      clearTimeout(timer)
      lastError = err instanceof Error ? err.message : String(err)
      if (attempt < TOOL_MAX_RETRIES) {
        await new Promise<void>(r => setTimeout(r, TOOL_RETRY_DELAYS_MS[attempt]))
        continue
      }
    }
  }

  return JSON.stringify({ error: lastError || 'Número máximo de tentativas atingido' })
}

const AI_BASE_URLS: Record<string, string> = {
  anthropic:  'https://api.anthropic.com',
  openai:     'https://api.openai.com',
  gemini:     'https://generativelanguage.googleapis.com',
  groq:       'https://api.groq.com/openai',
  openrouter: 'https://openrouter.ai/api',
  deepseek:   'https://api.deepseek.com',
  grok:       'https://api.x.ai',
}

const AI_FORMAT: Record<string, 'openai' | 'anthropic' | 'gemini'> = {
  anthropic:  'anthropic',
  openai:     'openai',
  gemini:     'gemini',
  groq:       'openai',
  openrouter: 'openai',
  deepseek:   'openai',
  grok:       'openai',
}

export async function loadAiHistory(
  supabase: SupabaseClient,
  orgId: string,
  flowId: string,
  nodeId: string,
  leadId: string | null,
  maxTurns: number,
): Promise<AiMessage[]> {
  if (!leadId) return []
  // Fase 25.4: ordenar só por created_at empata sempre dentro da mesma dupla
  // user+assistant (mesmo INSERT, mesma transação → mesmo now()) — seq é uma
  // bigserial estritamente monotônica, preserva a ordem real de inserção
  // mesmo com created_at idêntico (ver migration 412).
  const { data } = await supabase
    .from('ai_agent_messages')
    .select('role, content')
    .eq('org_id', orgId)
    .eq('flow_id', flowId)
    .eq('node_id', nodeId)
    .eq('lead_id', leadId)
    .order('seq', { ascending: false })
    .limit(maxTurns * 2)
  if (!data) return []
  return (data as AiMessage[]).reverse()
}

export async function saveAiHistory(
  supabase: SupabaseClient,
  orgId: string,
  flowId: string,
  nodeId: string,
  leadId: string | null,
  userMessage: string,
  assistantReply: string,
  tokensUsed: number,
  windowSize: number,
): Promise<void> {
  if (!leadId) return

  await supabase.from('ai_agent_messages').insert([
    { org_id: orgId, flow_id: flowId, node_id: nodeId, lead_id: leadId, role: 'user', content: userMessage, tokens_used: 0 },
    { org_id: orgId, flow_id: flowId, node_id: nodeId, lead_id: leadId, role: 'assistant', content: assistantReply, tokens_used: tokensUsed },
  ])

  // Prune messages beyond the window so the DB stays bounded.
  // Each "turn" = 1 user + 1 assistant message, so the max row count is windowSize * 2.
  const { data: allIds } = await supabase
    .from('ai_agent_messages')
    .select('id')
    .eq('org_id', orgId)
    .eq('flow_id', flowId)
    .eq('node_id', nodeId)
    .eq('lead_id', leadId)
    .order('seq', { ascending: true })

  const maxRows = windowSize * 2
  if (allIds && allIds.length > maxRows) {
    const toDelete = (allIds as { id: string }[])
      .slice(0, allIds.length - maxRows)
      .map((m) => m.id)
    await supabase.from('ai_agent_messages').delete().in('id', toDelete).eq('org_id', orgId)
  }
}

// ============================================================
// Tool definitions builders (per provider format)
// ============================================================

type OpenAiTool = {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: { type: 'object'; properties: Record<string, unknown> }
  }
}

type AnthropicTool = {
  name: string
  description: string
  input_schema: { type: 'object'; properties: Record<string, unknown> }
}

type GeminiTool = {
  function_declarations: Array<{
    name: string
    description: string
    parameters: { type: 'OBJECT'; properties: Record<string, unknown> }
  }>
}

const TOOL_PARAMETERS_OPENAI = {
  type: 'object' as const,
  properties: {
    body: { type: 'string', description: 'Corpo da requisição em JSON (para POST/PUT/PATCH)' },
    query_params: { type: 'object', description: 'Parâmetros extras de query string (key→value)' },
  },
}

const TOOL_PARAMETERS_ANTHROPIC = {
  type: 'object' as const,
  properties: {
    body: { type: 'string', description: 'Corpo da requisição em JSON (para POST/PUT/PATCH)' },
    query_params: { type: 'object', description: 'Parâmetros extras de query string (key→value)' },
  },
}

const TOOL_PARAMETERS_GEMINI = {
  type: 'OBJECT' as const,
  properties: {
    body: { type: 'STRING', description: 'Corpo da requisição em JSON (para POST/PUT/PATCH)' },
    query_params: { type: 'OBJECT', description: 'Parâmetros extras de query string (key→value)' },
  },
}

const CALCULATOR_PARAMETERS_OPENAI = {
  type: 'object' as const,
  properties: {
    expression: { type: 'string', description: 'Expressão matemática usando apenas dígitos e os operadores + - * / ^ ( ). Ex: "340 * 0.15 + 23.9"' },
  },
  required: ['expression'],
}

const CALCULATOR_PARAMETERS_ANTHROPIC = {
  type: 'object' as const,
  properties: {
    expression: { type: 'string', description: 'Expressão matemática usando apenas dígitos e os operadores + - * / ^ ( ). Ex: "340 * 0.15 + 23.9"' },
  },
  required: ['expression'],
}

const CALCULATOR_PARAMETERS_GEMINI = {
  type: 'OBJECT' as const,
  properties: {
    expression: { type: 'STRING', description: 'Expressão matemática usando apenas dígitos e os operadores + - * / ^ ( ). Ex: "340 * 0.15 + 23.9"' },
  },
  required: ['expression'],
}

const KB_PARAMETERS_OPENAI = {
  type: 'object' as const,
  properties: {
    query: { type: 'string', description: 'A pergunta ou termo de busca para consultar a base de conhecimento' },
  },
  required: ['query'],
}

const KB_PARAMETERS_ANTHROPIC = {
  type: 'object' as const,
  properties: {
    query: { type: 'string', description: 'A pergunta ou termo de busca para consultar a base de conhecimento' },
  },
  required: ['query'],
}

const KB_PARAMETERS_GEMINI = {
  type: 'OBJECT' as const,
  properties: {
    query: { type: 'STRING', description: 'A pergunta ou termo de busca para consultar a base de conhecimento' },
  },
  required: ['query'],
}

const MAX_TOOL_DESC_LEN = 200

function sanitizeToolText(s: string): string {
  return s
    .replace(/[\r\n]+/g, ' ')
    .replace(/\*\*/g, '')
    .replace(/#{1,6}\s/g, '')
    .trim()
    .slice(0, MAX_TOOL_DESC_LEN)
}

// Sanitize tool name to only allow provider-safe identifier characters.
// Prevents collisions and prompt injection via tool names.
function toolName(t: ToolNode): string {
  return (t.payload.tool_name ?? `tool_${t.id}`)
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 64)
}

// Sanitize description to prevent prompt injection via tool descriptions.
// Never embed the URL in the fallback (it may contain query-string credentials).
function toolDesc(t: ToolNode): string {
  if (t.payload.tool_description) return sanitizeToolText(t.payload.tool_description)
  if (t.type === 'calculator_tool') return 'Calculadora — avalia expressões matemáticas'
  if (t.type === 'knowledge_base_tool') return 'Busca informações na base de conhecimento da empresa'
  if (t.type === 'mcp_tool') return `Ferramenta MCP: ${t.payload.mcp_tool_name}`
  return `Ferramenta HTTP ${(t as HttpToolNode).payload.method ?? 'GET'}`
}

// Validates that all tool names are unique after sanitization.
// Duplicate names cause silent wrong-tool execution.
function assertUniqueToolNames(toolNodes: ToolNode[]): void {
  const seen = new Set<string>()
  for (const t of toolNodes) {
    const name = toolName(t)
    if (seen.has(name)) throw new Error(`Ferramentas com nomes duplicados após sanitização: "${name}"`)
    seen.add(name)
  }
}

// Injects tool names and descriptions into the system prompt so the model
// understands which tools are available and when to call each one.
function buildToolAwareSystemPrompt(systemPrompt: string, toolNodes: ToolNode[]): string {
  if (!toolNodes.length) return systemPrompt

  const toolList = toolNodes
    .map(t => `- **${toolName(t)}**: ${toolDesc(t)}`)
    .join('\n')

  return `${systemPrompt}

## Ferramentas HTTP disponíveis
Você tem acesso às seguintes ferramentas. Chame-as quantas vezes for necessário antes de formular a resposta final. Se uma ferramenta retornar erro ou rate limit, tente novamente — a ferramenta possui retry automático:

${toolList}

Regra obrigatória: colete todas as informações necessárias usando as ferramentas antes de responder ao usuário. Não formule a resposta final antes de ter consultado as ferramentas relevantes.`
}

function buildOpenAiTools(toolNodes: ToolNode[]): OpenAiTool[] {
  return toolNodes.map(t => ({
    type: 'function',
    function: {
      name: toolName(t),
      description: toolDesc(t),
      parameters:
        t.type === 'calculator_tool' ? CALCULATOR_PARAMETERS_OPENAI :
        t.type === 'knowledge_base_tool' ? KB_PARAMETERS_OPENAI :
        t.type === 'mcp_tool' ? (t.payload.mcp_input_schema as { type: 'object'; properties: Record<string, unknown> }) :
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
      t.type === 'mcp_tool' ? (t.payload.mcp_input_schema as { type: 'object'; properties: Record<string, unknown> }) :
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
        t.type === 'mcp_tool' ? (translateJsonSchemaToGeminiSchema(t.payload.mcp_input_schema) as { type: 'OBJECT'; properties: Record<string, unknown> }) :
        TOOL_PARAMETERS_GEMINI,
    })),
  }]
}

// ============================================================
// Provider fetch com retry — a chamada principal ao provedor de IA não tinha
// nenhum retry (diferente de executeHttpTool, que já tenta até 3x em 429/5xx).
// Um 429 transitório do provedor derrubava o nó inteiro na primeira tentativa.
// Mesmos parâmetros de backoff de executeHttpTool, pra manter o orçamento de
// tempo do nó (timeout_sec, padrão 30s/máx 60s) previsível.
// ============================================================

const PROVIDER_MAX_RETRIES = 3
const PROVIDER_RETRY_DELAYS_MS = [1000, 2000, 4000]
const PROVIDER_RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504])

async function fetchAiProviderWithRetry(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 0; attempt <= PROVIDER_MAX_RETRIES; attempt++) {
    let resp: Response
    try {
      resp = await fetch(url, init)
    } catch (err) {
      if (attempt < PROVIDER_MAX_RETRIES && (init.signal as AbortSignal | undefined)?.aborted !== true) {
        await new Promise<void>(r => setTimeout(r, PROVIDER_RETRY_DELAYS_MS[attempt]))
        continue
      }
      throw err
    }
    if (PROVIDER_RETRYABLE_STATUSES.has(resp.status) && attempt < PROVIDER_MAX_RETRIES) {
      await new Promise<void>(r => setTimeout(r, PROVIDER_RETRY_DELAYS_MS[attempt]))
      continue
    }
    return resp
  }
  // Inalcançável (o loop sempre retorna ou lança na última iteração) — só pra satisfazer o compilador.
  throw new Error('fetchAiProviderWithRetry: esgotou tentativas sem resposta')
}

// ============================================================
// Main provider caller
// ============================================================

export async function callAiProvider(opts: {
  provider: string
  modelId: string
  apiKey: string
  systemPrompt: string
  history: AiMessage[]
  userMessage: string
  maxTokens: number
  temperature: number
  signal: AbortSignal
  toolNodes?: ToolNode[]
  supabase: SupabaseClient
  orgId: string
}): Promise<{ text: string; model: string; tokens: number }> {
  const { provider, modelId, apiKey, systemPrompt, history, userMessage, maxTokens, temperature, signal, toolNodes, supabase, orgId } = opts
  const baseUrl = AI_BASE_URLS[provider]
  const format = AI_FORMAT[provider]
  if (!baseUrl || !format) throw new Error(`Provider desconhecido: ${provider}`)

  const hasTools = (toolNodes?.length ?? 0) > 0
  if (hasTools) assertUniqueToolNames(toolNodes!)

  // ============================================================
  // OpenAI-compatible (openai, groq, openrouter, deepseek, grok)
  // Multi-turn tool loop: runs until the model stops requesting tools
  // or until MAX_TOOL_ITERATIONS is reached, then forces a text response.
  // ============================================================
  if (format === 'openai') {
    const MAX_TOOL_ITERATIONS = 8
    const effectiveSystemPrompt = hasTools
      ? buildToolAwareSystemPrompt(systemPrompt, toolNodes!)
      : systemPrompt

    type OpenAiToolCall = { id: string; type: string; function: { name: string; arguments: string } }
    type OpenAiChoice = {
      message: { content: string | null; tool_calls?: OpenAiToolCall[] }
      finish_reason: string
    }
    type OpenAiResponse = { choices: OpenAiChoice[]; model: string; usage?: { total_tokens?: number } }

    let messages: unknown[] = [
      { role: 'system', content: effectiveSystemPrompt },
      ...history,
      { role: 'user', content: userMessage },
    ]
    let totalTokens = 0
    let lastModel = modelId

    for (let iter = 0; iter <= MAX_TOOL_ITERATIONS; iter++) {
      const isLastIter = iter === MAX_TOOL_ITERATIONS
      const reqBody: Record<string, unknown> = { model: modelId, messages, max_tokens: maxTokens, temperature }
      if (hasTools && !isLastIter) {
        reqBody.tools = buildOpenAiTools(toolNodes!)
        reqBody.tool_choice = 'auto'
      }

      const res = await fetchAiProviderWithRetry(`${baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(reqBody),
        signal,
        redirect: 'manual',
      })
      if (!res.ok) {
        const errBody = await res.text().catch(() => '')
        throw new Error(`${provider} error ${res.status}: ${errBody.slice(0, 200)}`)
      }

      const data = await res.json() as OpenAiResponse
      totalTokens += data.usage?.total_tokens ?? 0
      lastModel = data.model ?? modelId
      const choice = data.choices[0]

      // No tool calls (or last iteration) → final text response
      if (!hasTools || isLastIter || choice?.finish_reason !== 'tool_calls' || !choice.message.tool_calls?.length) {
        return { text: choice?.message?.content ?? '', model: lastModel, tokens: totalTokens }
      }

      // Process all tool calls the model requested in this iteration (may be >1 with parallel tool calling)
      const assistantMsg: unknown = {
        role: 'assistant',
        content: choice.message.content ?? null,
        tool_calls: choice.message.tool_calls,
      }
      const toolResultMsgs: unknown[] = []
      for (const tc of choice.message.tool_calls) {
        let args: Record<string, unknown>
        try { args = JSON.parse(tc.function.arguments || '{}') } catch { args = {} }
        const matchedTool = toolNodes!.find(t => toolName(t) === tc.function.name)
        const toolResult = matchedTool
          ? matchedTool.type === 'calculator_tool'
            ? await executeCalculatorTool(matchedTool, args)
            : matchedTool.type === 'knowledge_base_tool'
              ? await raceWithSignal(executeKnowledgeBaseTool(matchedTool, args, supabase, orgId), signal)
              : matchedTool.type === 'mcp_tool'
                ? await raceWithSignal(executeMcpTool(matchedTool, args, supabase, orgId), signal)
                : await raceWithSignal(executeHttpTool(matchedTool, args, supabase, orgId), signal)
          : JSON.stringify({ error: `Ferramenta '${tc.function.name}' não encontrada` })
        toolResultMsgs.push({ role: 'tool', tool_call_id: tc.id, content: toolResult })
      }

      messages = [...messages, assistantMsg, ...toolResultMsgs]
    }

    return { text: '', model: lastModel, tokens: totalTokens }
  }

  // ============================================================
  // Anthropic
  // Multi-turn tool loop: Anthropic supports multiple tool_use blocks
  // per response; we process all of them before the next AI call.
  // ============================================================
  if (format === 'anthropic') {
    const MAX_TOOL_ITERATIONS = 8
    const effectiveSystemPrompt = hasTools
      ? buildToolAwareSystemPrompt(systemPrompt, toolNodes!)
      : systemPrompt

    type AnthContentBlock = { type: string; text?: string; id?: string; name?: string; input?: unknown }
    type AnthResponse = {
      content: AnthContentBlock[]
      model: string
      stop_reason: string
      usage?: { input_tokens?: number; output_tokens?: number }
    }

    const anthHeaders = { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' }
    let anthMsgs: unknown[] = [...history, { role: 'user', content: userMessage }]
    let totalTokens = 0
    let lastModel = modelId

    for (let iter = 0; iter <= MAX_TOOL_ITERATIONS; iter++) {
      const isLastIter = iter === MAX_TOOL_ITERATIONS
      const reqBody: Record<string, unknown> = {
        model: modelId, system: effectiveSystemPrompt, messages: anthMsgs, max_tokens: maxTokens,
      }
      if (hasTools && !isLastIter) reqBody.tools = buildAnthropicTools(toolNodes!)

      const res = await fetchAiProviderWithRetry(`${baseUrl}/v1/messages`, {
        method: 'POST', headers: anthHeaders, body: JSON.stringify(reqBody), signal, redirect: 'manual',
      })
      if (!res.ok) {
        const errBody = await res.text().catch(() => '')
        throw new Error(`Anthropic error ${res.status}: ${errBody.slice(0, 200)}`)
      }

      const data = await res.json() as AnthResponse
      totalTokens += (data.usage?.input_tokens ?? 0) + (data.usage?.output_tokens ?? 0)
      lastModel = data.model ?? modelId

      // No tool_use (or last iteration) → final text response
      if (!hasTools || isLastIter || data.stop_reason !== 'tool_use') {
        const textBlock = data.content.find(b => b.type === 'text')
        return { text: textBlock?.text ?? '', model: lastModel, tokens: totalTokens }
      }

      const toolUseBlocks = data.content.filter(b => b.type === 'tool_use')
      if (!toolUseBlocks.length) {
        const textBlock = data.content.find(b => b.type === 'text')
        return { text: textBlock?.text ?? '', model: lastModel, tokens: totalTokens }
      }

      // Push assistant turn (may contain both text and tool_use blocks)
      anthMsgs = [...anthMsgs, { role: 'assistant', content: data.content }]

      // Execute all tool_use blocks in parallel then push tool results in one user turn
      const toolResults = await Promise.all(
        toolUseBlocks.map(async (tuBlock) => {
          const args = (tuBlock.input ?? {}) as Record<string, unknown>
          const matchedTool = toolNodes!.find(t => toolName(t) === tuBlock.name)
          const toolResult = matchedTool
            ? matchedTool.type === 'calculator_tool'
              ? await executeCalculatorTool(matchedTool, args)
              : matchedTool.type === 'knowledge_base_tool'
                ? await raceWithSignal(executeKnowledgeBaseTool(matchedTool, args, supabase, orgId), signal)
                : matchedTool.type === 'mcp_tool'
                  ? await raceWithSignal(executeMcpTool(matchedTool, args, supabase, orgId), signal)
                  : await raceWithSignal(executeHttpTool(matchedTool, args, supabase, orgId), signal)
            : JSON.stringify({ error: `Ferramenta '${tuBlock.name!}' não encontrada` })
          return { type: 'tool_result', tool_use_id: tuBlock.id!, content: toolResult }
        })
      )
      anthMsgs = [...anthMsgs, { role: 'user', content: toolResults }]
    }

    return { text: '', model: lastModel, tokens: totalTokens }
  }

  // ============================================================
  // Gemini
  // Multi-turn tool loop: Gemini may return multiple functionCall parts
  // in one response; all are processed before the next AI call.
  // API key sent via x-goog-api-key header — never via URL query param.
  // ============================================================
  if (format === 'gemini') {
    const MAX_TOOL_ITERATIONS = 8
    const effectiveSystemPrompt = hasTools
      ? buildToolAwareSystemPrompt(systemPrompt, toolNodes!)
      : systemPrompt

    type GeminiPart = { text?: string; functionCall?: { name: string; args: Record<string, unknown> } }
    type GeminiResponse = {
      candidates: Array<{ content: { parts: GeminiPart[] }; finishReason?: string }>
      usageMetadata?: { totalTokenCount?: number }
    }

    const geminiBaseBody: Record<string, unknown> = {
      system_instruction: { parts: [{ text: effectiveSystemPrompt }] },
      generationConfig: { maxOutputTokens: maxTokens, temperature },
    }
    const geminiHeaders = { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey }
    const geminiEndpoint = `${baseUrl}/v1beta/models/${modelId}:generateContent`

    let contents: unknown[] = [
      ...history.map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      { role: 'user', parts: [{ text: userMessage }] },
    ]
    let totalTokens = 0

    for (let iter = 0; iter <= MAX_TOOL_ITERATIONS; iter++) {
      const isLastIter = iter === MAX_TOOL_ITERATIONS
      const reqBody: Record<string, unknown> = {
        ...geminiBaseBody,
        contents,
        ...(hasTools && !isLastIter ? { tools: buildGeminiTools(toolNodes!) } : {}),
      }

      let res: Response
      try {
        res = await fetchAiProviderWithRetry(geminiEndpoint, { method: 'POST', headers: geminiHeaders, body: JSON.stringify(reqBody), signal, redirect: 'manual' })
      } catch (err) {
        throw new Error(err instanceof Error ? err.message : String(err))
      }
      if (!res.ok) {
        const errBody = await res.text().catch(() => '')
        throw new Error(`Gemini error ${res.status}: ${errBody.slice(0, 200)}`)
      }

      const data = await res.json() as GeminiResponse
      totalTokens += data.usageMetadata?.totalTokenCount ?? 0
      const candidate = data.candidates[0]
      const parts = candidate?.content?.parts ?? []
      const fcParts = parts.filter(p => p.functionCall)

      // No function calls (or last iteration) → final text response
      if (!hasTools || isLastIter || !fcParts.length) {
        return { text: parts.find(p => p.text)?.text ?? '', model: modelId, tokens: totalTokens }
      }

      // Append model turn with all function calls, then execute and append user turn with all results
      contents = [...contents, { role: 'model', parts }]

      const toolResultParts = await Promise.all(
        fcParts.map(async (part) => {
          const fc = part.functionCall!
          const matchedTool = toolNodes!.find(t => toolName(t) === fc.name)
          const toolResult = matchedTool
            ? matchedTool.type === 'calculator_tool'
              ? await executeCalculatorTool(matchedTool, fc.args ?? {})
              : matchedTool.type === 'knowledge_base_tool'
                ? await raceWithSignal(executeKnowledgeBaseTool(matchedTool, fc.args ?? {}, supabase, orgId), signal)
                : matchedTool.type === 'mcp_tool'
                  ? await raceWithSignal(executeMcpTool(matchedTool, fc.args ?? {}, supabase, orgId), signal)
                  : await raceWithSignal(executeHttpTool(matchedTool, fc.args ?? {}, supabase, orgId), signal)
            : JSON.stringify({ error: `Ferramenta '${fc.name}' não encontrada` })
          return { functionResponse: { name: fc.name, response: { content: toolResult } } }
        })
      )
      contents = [...contents, { role: 'user', parts: toolResultParts }]
    }

    return { text: '', model: modelId, tokens: totalTokens }
  }

  throw new Error(`Formato de API desconhecido: ${format}`)
}

// ============================================================
// Calculator Tool — parser matemático seguro (sem eval/Function/lib externa)
// ============================================================

export type CalculatorToolPayload = {
  tool_name?: string
  tool_description?: string
}

export type CalculatorToolNode = {
  id: string
  type: 'calculator_tool'
  payload: CalculatorToolPayload
}

export type ToolNode = HttpToolNode | CalculatorToolNode | KnowledgeBaseToolNode | McpToolNode

type Token = { kind: 'num' | 'op' | 'lparen' | 'rparen'; value: string }

const MATH_ALLOWED_CHARS = /^[0-9+\-*/^().\s]+$/

function tokenizeMathExpression(expr: string): Token[] {
  if (!MATH_ALLOWED_CHARS.test(expr)) {
    throw new Error('Expressão contém caracteres não permitidos — só dígitos e + - * / ^ ( ) são aceitos')
  }
  const tokens: Token[] = []
  let i = 0
  while (i < expr.length) {
    const c = expr[i]
    if (/\s/.test(c)) { i++; continue }
    if (/[0-9.]/.test(c)) {
      let numStr = ''
      while (i < expr.length && /[0-9.]/.test(expr[i])) { numStr += expr[i]; i++ }
      if ((numStr.match(/\./g) ?? []).length > 1) throw new Error(`Número malformado: "${numStr}"`)
      tokens.push({ kind: 'num', value: numStr })
      continue
    }
    if (c === '(') { tokens.push({ kind: 'lparen', value: c }); i++; continue }
    if (c === ')') { tokens.push({ kind: 'rparen', value: c }); i++; continue }
    if ('+-*/^'.includes(c)) { tokens.push({ kind: 'op', value: c }); i++; continue }
    throw new Error(`Caractere inesperado: "${c}"`)
  }
  if (tokens.length === 0) throw new Error('Expressão vazia')
  return tokens
}

// Recursive-descent parser. Gramática (precedência crescente):
//   expr   := term (('+' | '-') term)*
//   term   := power (('*' | '/') power)*
//   power  := unary ('^' power)?        -- associa à direita
//   unary  := '-' unary | primary
//   primary := NUMBER | '(' expr ')'
function parseMathTokens(tokens: Token[]): number {
  let pos = 0

  function peek(): Token | undefined { return tokens[pos] }
  function consume(): Token {
    const t = tokens[pos]
    if (!t) throw new Error('Expressão incompleta')
    pos++
    return t
  }

  function parseExpr(): number {
    let value = parseTerm()
    while (peek() && peek()!.kind === 'op' && (peek()!.value === '+' || peek()!.value === '-')) {
      const op = consume().value
      const rhs = parseTerm()
      value = op === '+' ? value + rhs : value - rhs
    }
    return value
  }

  function parseTerm(): number {
    let value = parsePower()
    while (peek() && peek()!.kind === 'op' && (peek()!.value === '*' || peek()!.value === '/')) {
      const op = consume().value
      const rhs = parsePower()
      if (op === '/') {
        if (rhs === 0) throw new Error('Divisão por zero')
        value = value / rhs
      } else {
        value = value * rhs
      }
    }
    return value
  }

  function parsePower(): number {
    const base = parseUnary()
    if (peek() && peek()!.kind === 'op' && peek()!.value === '^') {
      consume()
      const exponent = parsePower() // associa à direita: recursão, não loop
      return Math.pow(base, exponent)
    }
    return base
  }

  function parseUnary(): number {
    if (peek() && peek()!.kind === 'op' && peek()!.value === '-') {
      consume()
      return -parseUnary()
    }
    return parsePrimary()
  }

  function parsePrimary(): number {
    const t = peek()
    if (!t) throw new Error('Expressão incompleta')
    if (t.kind === 'num') {
      consume()
      return parseFloat(t.value)
    }
    if (t.kind === 'lparen') {
      consume()
      const value = parseExpr()
      const closing = peek()
      if (!closing || closing.kind !== 'rparen') throw new Error('Parênteses desbalanceados')
      consume()
      return value
    }
    throw new Error(`Token inesperado: "${t.value}"`)
  }

  const result = parseExpr()
  if (pos < tokens.length) throw new Error(`Token inesperado após o fim da expressão: "${tokens[pos].value}"`)
  return result
}

export function evaluateMathExpression(expr: string): number {
  const tokens = tokenizeMathExpression(expr)
  const result = parseMathTokens(tokens)
  if (!Number.isFinite(result)) throw new Error('Resultado inválido (overflow ou expressão malformada)')
  return result
}

export async function executeCalculatorTool(
  _tool: CalculatorToolNode,
  toolArgs: Record<string, unknown>,
): Promise<string> {
  const expression = String(toolArgs.expression ?? '')
  // Fase 25.7 (BAIXO): parseUnary/parsePrimary recorrem por caractere — uma
  // expressão gigante estoura a pilha (RangeError). Já contido pelo
  // try/catch abaixo, mas um cap evita o custo de recursão inútil antes de
  // nem começar a parsear.
  if (expression.length > 500) {
    return JSON.stringify({ error: 'Expressão matemática muito longa (máx. 500 caracteres)' })
  }
  try {
    const result = evaluateMathExpression(expression)
    return JSON.stringify({ result })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return JSON.stringify({ error: msg })
  }
}

// ============================================================
// Knowledge Base Tool — busca por similaridade via pgvector
// ============================================================

export type KnowledgeBaseToolPayload = {
  tool_name?: string
  tool_description?: string
  credential_id: string
}

export type KnowledgeBaseToolNode = {
  id: string
  type: 'knowledge_base_tool'
  payload: KnowledgeBaseToolPayload
}

export function formatKnowledgeBaseMatches(matches: Array<{ chunk_text: string; similarity: number }>): string {
  if (matches.length === 0) return 'Nenhum conteúdo relevante encontrado na base de conhecimento.'
  return matches.map((m, i) => `[Trecho ${i + 1}]\n${m.chunk_text}`).join('\n\n')
}

export async function executeKnowledgeBaseTool(
  tool: KnowledgeBaseToolNode,
  toolArgs: Record<string, unknown>,
  supabase: SupabaseClient,
  orgId: string,
): Promise<string> {
  const query = String(toolArgs.query ?? '')
  if (!query.trim()) return JSON.stringify({ error: 'Nenhuma pergunta fornecida' })

  try {
    const { data: credential } = await supabase
      .from('ai_agent_credentials')
      .select('provider')
      .eq('id', tool.payload.credential_id)
      .eq('org_id', orgId)
      .single()
    if (!credential) return JSON.stringify({ error: 'Credencial da base de conhecimento não encontrada' })

    // Confirma que a credencial configurada nesta ferramenta usa o mesmo
    // provider já travado pra organização (embeddings de dimensões
    // diferentes não são comparáveis — sem essa checagem, um nó com
    // credencial de um provider antigo geraria um vetor incompatível e a
    // busca voltaria silenciosamente vazia, sem nenhum erro visível).
    const { data: existingDocs } = await supabase
      .from('knowledge_base_documents')
      .select('embedding_provider')
      .eq('org_id', orgId)
      .limit(1)
    const lockedProvider = existingDocs && existingDocs.length > 0 ? existingDocs[0].embedding_provider : null
    if (lockedProvider && lockedProvider !== credential.provider) {
      return JSON.stringify({
        error: `A credencial desta ferramenta usa o provider "${credential.provider}", mas a organização já está travada em "${lockedProvider}". Reconfigure a ferramenta com uma credencial de "${lockedProvider}".`,
      })
    }

    const { data: apiKey } = await supabase.rpc('get_ai_agent_key', {
      p_credential_id: tool.payload.credential_id,
      p_org_id: orgId,
    })
    if (!apiKey) return JSON.stringify({ error: 'Credencial da base de conhecimento não encontrada' })

    const { embeddings: [embedding] } = await embedTexts(credential.provider as EmbeddingProvider, apiKey as string, [query])

    const { data: matches, error } = await supabase.rpc('match_knowledge_base_chunks', {
      p_org_id: orgId,
      p_query_embedding: embedding,
      p_match_count: 5,
    })
    if (error) throw new Error(error.message)

    const context = formatKnowledgeBaseMatches((matches ?? []) as Array<{ chunk_text: string; similarity: number }>)
    return JSON.stringify({ result: context })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return JSON.stringify({ error: msg })
  }
}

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
  supabase: SupabaseClient,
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

    // Fase 4a da mega-auditoria (CRÍTICO): executeMcpTool nunca revalidava a
    // URL antes de chamar mcpCallTool — só save-mcp-server (cadastro) e
    // mcp-discover-tools (listagem) a conferiam. A EXECUÇÃO do fluxo roda
    // desatendida via cron/gatilho, então a URL é conferida aqui, resolvendo o
    // DNS e exigindo IP público (mesma regra do cadastro). Reduz a janela de DNS
    // rebinding, mas NÃO a elimina: o fetch resolve o nome de novo.
    if (!(await isPublicHttpUrlResolved(server.url))) {
      return JSON.stringify({ error: 'A URL cadastrada para este servidor MCP não é mais válida (rede privada/local).' })
    }
    // A URL do token OAuth também é buscada neste processo (POST com client_id/client_secret) e não era
    // conferida na execução: só no cadastro, com a regra fraca. Mesma regra do servidor.
    if (server.oauth_token_url && !(await isPublicHttpUrlResolved(server.oauth_token_url))) {
      return JSON.stringify({ error: 'A URL de token OAuth cadastrada para este servidor MCP não é mais válida (rede privada/local).' })
    }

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
