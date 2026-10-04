import type { ApiEndpointDoc, ApiHttpMethod, ApiIdempotency, ApiParamDoc } from './apiReference.types'
import { API_BASE_URL, IDEMPOTENCY_EXAMPLE_KEY, TOKEN_PLACEHOLDER } from './apiConstants'

// Geradores PUROS dos exemplos copiáveis (cURL, Postman e N8N) a partir de uma
// requisição descrita de forma neutra. O token só aparece onde o chamador o
// informa (`token`) -- e, nesse caso, exatamente UMA vez por exemplo, no header
// Authorization. Sem `token`, entra o TOKEN_PLACEHOLDER (não hexadecimal, nunca
// aceito pelo gateway). Nada aqui lê estado global nem faz I/O.

export interface SampleRequest {
  method: ApiHttpMethod
  /** Caminho sob /v1 com parâmetros `:nome`. */
  path: string
  params?: readonly ApiParamDoc[]
  body?: unknown
  idempotency?: ApiIdempotency
  token?: string
  baseUrl?: string
}

export interface N8nSample {
  /** Passo a passo da configuração do nó HTTP Request. */
  steps: string
  /** JSON do nó, pra colar direto no canvas do N8N (Ctrl+V). */
  nodeJson: string
}

const BODY_METHODS: ReadonlySet<ApiHttpMethod> = new Set(['POST', 'PUT', 'PATCH'])

function hasBody(req: SampleRequest): boolean {
  return BODY_METHODS.has(req.method) && req.body !== undefined
}

function tokenOf(req: SampleRequest): string {
  return req.token ?? TOKEN_PLACEHOLDER
}

function baseOf(req: SampleRequest): string {
  return (req.baseUrl ?? API_BASE_URL).replace(/\/+$/, '')
}

function requiredQuery(req: SampleRequest): string {
  const pairs = (req.params ?? [])
    .filter((p) => p.in === 'query' && p.required)
    .map((p) => `${encodeURIComponent(p.name)}=VALOR`)
  return pairs.length > 0 ? `?${pairs.join('&')}` : ''
}

/** `:id` -> `ID` (placeholder em maiúsculas, fácil de achar e trocar; `{}` seria interpretado pelo curl). */
function fillPath(path: string, style: 'upper' | 'keep'): string {
  if (style === 'keep') return path
  return path.replace(/:([a-z][a-z0-9_]*)/gi, (_match, name: string) => name.toUpperCase())
}

function shellUrl(req: SampleRequest): string {
  return `${baseOf(req)}${fillPath(req.path, 'upper')}${requiredQuery(req)}`
}

function bodyText(req: SampleRequest): string {
  return JSON.stringify(req.body, null, 2) ?? 'null'
}

/** Aspas simples dentro de uma string entre aspas simples no shell: '  ->  '\'' */
function shellEscape(text: string): string {
  return text.replace(/'/g, `'\\''`)
}

export function buildCurl(req: SampleRequest): string {
  const lines: string[] = []
  const verb = req.method === 'GET' ? '' : `-X ${req.method} `
  lines.push(`curl ${verb}'${shellEscape(shellUrl(req))}'`)
  lines.push(`  -H 'Authorization: Bearer ${shellEscape(tokenOf(req))}'`)
  if (hasBody(req)) lines.push(`  -H 'Content-Type: application/json'`)
  if (req.idempotency === 'required') lines.push(`  -H 'Idempotency-Key: ${IDEMPOTENCY_EXAMPLE_KEY}'`)
  if (hasBody(req)) lines.push(`  -d '${shellEscape(bodyText(req))}'`)
  return lines.join(' \\\n')
}

function pathVariables(req: SampleRequest): string[] {
  const names = Array.from(req.path.matchAll(/:([a-z][a-z0-9_]*)/gi), (m) => m[1])
  return names.length > 0 ? [`Params → Path Variables: ${names.map((n) => `${n} = VALOR`).join(' · ')}`] : []
}

export function buildPostman(req: SampleRequest): string {
  const lines = [
    `Método: ${req.method}`,
    `URL: ${baseOf(req)}${fillPath(req.path, 'keep')}${requiredQuery(req)}`,
    ...pathVariables(req),
    `Authorization → Type: Bearer Token → Token: ${tokenOf(req)}`,
  ]
  if (req.idempotency === 'required') lines.push(`Headers: Idempotency-Key = ${IDEMPOTENCY_EXAMPLE_KEY}`)
  if (hasBody(req)) {
    lines.push('Body → raw → JSON (o Postman já define o Content-Type):')
    lines.push(bodyText(req))
  }
  return lines.join('\n')
}

function n8nNode(req: SampleRequest): Record<string, unknown> {
  const parameters: Record<string, unknown> = {
    method: req.method,
    url: shellUrl(req),
    authentication: 'genericCredentialType',
    genericAuthType: 'httpHeaderAuth',
  }
  if (req.idempotency === 'required') {
    parameters.sendHeaders = true
    parameters.headerParameters = { parameters: [{ name: 'Idempotency-Key', value: IDEMPOTENCY_EXAMPLE_KEY }] }
  }
  if (hasBody(req)) {
    parameters.sendBody = true
    parameters.specifyBody = 'json'
    parameters.jsonBody = bodyText(req)
  }
  return {
    parameters,
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    position: [0, 0],
    name: `DizPara ${req.method} ${fillPath(req.path, 'upper')}`.slice(0, 80),
  }
}

export function buildN8n(req: SampleRequest): N8nSample {
  const steps = [
    'Nó: HTTP Request',
    `Method: ${req.method}`,
    `URL: ${shellUrl(req)}`,
    'Authentication: Generic Credential Type → Header Auth',
    `  (credencial: Name = Authorization · Value = Bearer ${tokenOf(req)})`,
  ]
  if (req.idempotency === 'required') steps.push(`Send Headers: Idempotency-Key = ${IDEMPOTENCY_EXAMPLE_KEY}`)
  if (hasBody(req)) {
    steps.push('Send Body: ligado → Body Content Type: JSON → Specify Body: Using JSON')
    steps.push(bodyText(req))
  }
  return { steps: steps.join('\n'), nodeJson: JSON.stringify({ nodes: [n8nNode(req)], connections: {} }, null, 2) }
}

/** Monta a requisição de exemplo de um endpoint da referência (token sempre o placeholder). */
export function sampleFromEndpoint(endpoint: ApiEndpointDoc): SampleRequest {
  return {
    method: endpoint.method,
    path: endpoint.path,
    params: endpoint.params,
    body: endpoint.requestExample,
    idempotency: endpoint.idempotency,
  }
}
