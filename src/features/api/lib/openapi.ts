import { API_BASE_URL, TOKEN_PLACEHOLDER } from './apiConstants'
import type { ApiEndpointDoc, ApiParamDoc, ApiResourceDoc } from './apiReference.types'
import { exampleMeta } from './exampleMeta'

// Gera o documento OpenAPI 3.1 da API pública A PARTIR da mesma referência tipada
// (lib/reference/*) que alimenta a aba "Referência" -- uma fonte só, então o
// arquivo importável no Postman/Insomnia/N8N (docs/api/openapi.json) nunca
// diverge da tela. O teste __tests__/openapi.test.ts compara o resultado com o
// arquivo commitado e falha se alguém mudar a referência sem regerar.

type JsonSchema = Record<string, unknown>

export interface OpenApiDocument {
  openapi: '3.1.0'
  info: { title: string; version: string; description: string }
  servers: { url: string; description: string }[]
  security: Record<string, string[]>[]
  tags: { name: string; description: string }[]
  paths: Record<string, Record<string, unknown>>
  components: Record<string, unknown>
}

const API_VERSION = '1.0.0'
const REQUEST_ID_EXAMPLE = 'req_01HZX8K2M3N4P5Q6R7S8T9V0W1'

const SIMPLE_TYPES: Record<string, JsonSchema> = {
  string: { type: 'string' },
  text: { type: 'string' },
  uuid: { type: 'string', format: 'uuid' },
  email: { type: 'string', format: 'email' },
  url: { type: 'string', format: 'uri' },
  uri: { type: 'string', format: 'uri' },
  date: { type: 'string', format: 'date' },
  datetime: { type: 'string', format: 'date-time' },
  timestamp: { type: 'string', format: 'date-time' },
  integer: { type: 'integer' },
  int: { type: 'integer' },
  number: { type: 'number' },
  boolean: { type: 'boolean' },
  bool: { type: 'boolean' },
  object: { type: 'object' },
  array: { type: 'array', items: {} },
}

const ENUM_PATTERN = /^[a-z0-9_:-]+(\s*\|\s*[a-z0-9_:-]+)+$/i

/**
 * "X | null" (ou qualquer união de tipos simples) vira um `type` em lista; "a | b"
 * com valores literais vira enum. A diferença: se alguma parte é um tipo conhecido
 * (string, integer...) ou `null`, é união de tipos.
 */
function unionSchema(parts: string[]): JsonSchema | null {
  const isTypeName = (part: string) => part === 'null' || part in SIMPLE_TYPES
  if (!parts.some(isTypeName)) return null
  const types = parts.map((part) => (part === 'null' ? 'null' : SIMPLE_TYPES[part]?.type))
  if (types.some((t) => typeof t !== 'string')) return {}
  return { type: types }
}

/** Converte o tipo em texto livre da referência ("uuid", "string[]", "a | b") em JSON Schema. */
export function schemaForType(rawType: string): JsonSchema {
  const type = rawType.trim().toLowerCase()
  if (ENUM_PATTERN.test(type)) {
    const parts = type.split('|').map((value) => value.trim())
    return unionSchema(parts) ?? { type: 'string', enum: parts }
  }
  const isList = type.startsWith('array<') || /^[a-z]+\[\]/.test(type)
  const base = type.match(/^[a-z]+/)?.[0] ?? ''
  const simple = SIMPLE_TYPES[base]
  if (!simple) return {}
  return isList ? { type: 'array', items: simple } : simple
}

function toOpenApiPath(path: string): string {
  return path.replace(/:([a-z][a-z0-9_]*)/g, '{$1}')
}

function toParameter(param: ApiParamDoc, renames: Record<string, string>): Record<string, unknown> {
  const renamed = param.in === 'path' ? renames[param.name] : undefined
  return {
    name: renamed ?? param.name,
    in: param.in,
    required: param.required,
    description: param.description,
    schema: schemaForType(param.type),
    // Nome usado na referência/código quando o OpenAPI precisou unificar o caminho.
    ...(renamed ? { 'x-dizpara-param-name': param.name } : {}),
  }
}

// OpenAPI trata /forms/{id}/submissions e /forms/{slug}/submissions como o MESMO
// caminho (só o nome do parâmetro difere) e rejeita o documento. No código o
// roteador separa por método, então ambos existem: o primeiro nome vence e as
// demais operações do mesmo formato de caminho renomeiam o parâmetro.
function pathParamNames(path: string): string[] {
  return [...path.matchAll(/:([a-z][a-z0-9_]*)/g)].map((match) => match[1])
}

function structuralKey(path: string): string {
  return path.replace(/:([a-z][a-z0-9_]*)/g, ':')
}

function buildRequestBody(endpoint: ApiEndpointDoc): Record<string, unknown> | undefined {
  const bodyParams = endpoint.params.filter((param) => param.in === 'body')
  if (bodyParams.length === 0) return undefined
  const properties: Record<string, JsonSchema> = {}
  for (const param of bodyParams) {
    properties[param.name] = { ...schemaForType(param.type), description: param.description }
  }
  const required = bodyParams.filter((param) => param.required).map((param) => param.name)
  const schema: JsonSchema = { type: 'object', properties, ...(required.length ? { required } : {}) }
  return {
    required: required.length > 0,
    content: {
      'application/json': {
        schema,
        ...(endpoint.requestExample !== undefined ? { example: endpoint.requestExample } : {}),
      },
    },
  }
}

const FORBIDDEN_DESCRIPTION = '`insufficient_scope` — o token não tem o escopo necessário para esta rota.'

function envelopeContent(schemaRef: string, example: unknown): Record<string, unknown> {
  return { 'application/json': { schema: { $ref: schemaRef }, example } }
}

function buildResponses(endpoint: ApiEndpointDoc): Record<string, unknown> {
  const responses: Record<string, unknown> = {
    [String(endpoint.successStatus)]: {
      description: endpoint.quotaNote ? `Sucesso. ${endpoint.quotaNote}` : 'Sucesso.',
      content: envelopeContent('#/components/schemas/SuccessEnvelope', {
        data: endpoint.responseExample,
        error: null,
        meta: exampleMeta(endpoint, REQUEST_ID_EXAMPLE),
      }),
    },
    '401': { $ref: '#/components/responses/Unauthorized' },
    '429': { $ref: '#/components/responses/RateLimited' },
  }
  if (endpoint.scope !== null) responses['403'] = { $ref: '#/components/responses/Forbidden' }

  const byStatus = new Map<number, string[]>()
  for (const error of endpoint.errors) {
    byStatus.set(error.status, [...(byStatus.get(error.status) ?? []), `\`${error.code}\` — ${error.when}`])
  }
  for (const [status, lines] of byStatus) {
    const existing = responses[String(status)]
    // 403 já tem a resposta padrão (escopo): os motivos específicos da rota entram como complemento,
    // sem apagar o texto padrão (senão a rota "perde" o `insufficient_scope` na documentação).
    const hasStandard = existing && typeof existing === 'object' && '$ref' in existing
    const base = hasStandard ? (status === 403 ? `${FORBIDDEN_DESCRIPTION}\n` : 'Erro padrão. ') : ''
    responses[String(status)] = {
      description: `${base}${lines.join('\n')}`,
      content: envelopeContent('#/components/schemas/ErrorEnvelope', {
        data: null,
        error: { code: endpoint.errors.find((error) => error.status === status)?.code, message: '...' },
        meta: { request_id: REQUEST_ID_EXAMPLE },
      }),
    }
  }
  return responses
}

function buildOperation(
  resource: ApiResourceDoc,
  endpoint: ApiEndpointDoc,
  renames: Record<string, string>,
): Record<string, unknown> {
  const scopeLine = endpoint.scope ? `Escopo necessário: \`${endpoint.scope}\`.` : 'Qualquer token válido.'
  const parameters = endpoint.params.filter((param) => param.in !== 'body').map((param) => toParameter(param, renames))
  const requestBody = buildRequestBody(endpoint)
  return {
    operationId: endpoint.id,
    tags: [resource.title],
    summary: endpoint.summary,
    description: [endpoint.description, scopeLine, endpoint.quotaNote].filter(Boolean).join('\n\n'),
    ...(parameters.length ? { parameters } : {}),
    ...(requestBody ? { requestBody } : {}),
    responses: buildResponses(endpoint),
    'x-required-scope': endpoint.scope,
    'x-rate-limit-class': endpoint.rateClass,
    'x-idempotency': endpoint.idempotency,
  }
}

const COMPONENTS = {
  securitySchemes: {
    bearerAuth: {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'dzp_live_<64 hex>',
      description: `Token de API criado em "API e Integrações". Envie em \`Authorization: Bearer ${TOKEN_PLACEHOLDER}\`.`,
    },
  },
  schemas: {
    Meta: {
      type: 'object',
      properties: {
        request_id: { type: 'string', description: 'Identificador da requisição (cite-o ao falar com o suporte).' },
        has_more: { type: 'boolean', description: 'Há mais páginas (listas paginadas).' },
        next_cursor: { type: ['string', 'null'], description: 'Cursor da próxima página (listas paginadas).' },
        truncated: { type: 'boolean', description: 'Só em `GET /tags`: `true` se a organização tem mais de 1000 tags e a lista foi cortada.' },
        system_status_keys: {
          type: 'array',
          items: { type: 'string' },
          description: 'Só em `GET /pipeline/stages`: os 5 status nativos do funil (`novo`, `em_contato`, `qualificado`, `descartado`, `vendido`).',
        },
        total_leads: { type: 'integer', description: 'Só em `GET /pipeline/summary`: soma dos leads de todas as etapas listadas.' },
      },
      required: ['request_id'],
    },
    ApiError: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Código estável do erro.' },
        message: { type: 'string', description: 'Mensagem legível.' },
      },
      required: ['code', 'message'],
    },
    SuccessEnvelope: {
      type: 'object',
      properties: {
        data: { description: 'Conteúdo da resposta.' },
        error: { type: 'null' },
        meta: { $ref: '#/components/schemas/Meta' },
      },
      required: ['data', 'error', 'meta'],
    },
    ErrorEnvelope: {
      type: 'object',
      properties: {
        data: { type: 'null' },
        error: { $ref: '#/components/schemas/ApiError' },
        meta: { $ref: '#/components/schemas/Meta' },
      },
      required: ['data', 'error', 'meta'],
    },
  },
  responses: {
    Unauthorized: {
      description:
        '`unauthorized` — header `Authorization` ausente ou fora do formato `Bearer <token>` ("Envie o token no header Authorization: Bearer <token>."), ou token inexistente, expirado ou revogado (os três com a mesma mensagem, de propósito).',
      headers: {
        'WWW-Authenticate': { schema: { type: 'string', example: 'Bearer realm="dizpara-api"' }, description: 'Esquema de autenticação esperado.' },
      },
      content: envelopeContent('#/components/schemas/ErrorEnvelope', {
        data: null,
        error: { code: 'unauthorized', message: 'Token inválido, expirado ou revogado.' },
        meta: { request_id: REQUEST_ID_EXAMPLE },
      }),
    },
    Forbidden: {
      description: FORBIDDEN_DESCRIPTION,
      content: envelopeContent('#/components/schemas/ErrorEnvelope', {
        data: null,
        error: { code: 'insufficient_scope', message: 'Este token não tem o escopo necessário.' },
        meta: { request_id: REQUEST_ID_EXAMPLE },
      }),
    },
    RateLimited: {
      description: '`rate_limited` — limite de requisições por minuto atingido; veja o header `Retry-After`.',
      headers: { 'Retry-After': { schema: { type: 'integer' }, description: 'Segundos até poder tentar de novo.' } },
      content: envelopeContent('#/components/schemas/ErrorEnvelope', {
        data: null,
        error: { code: 'rate_limited', message: 'Muitas requisições.' },
        meta: { request_id: REQUEST_ID_EXAMPLE },
      }),
    },
  },
}

export function buildOpenApiDocument(resources: ApiResourceDoc[]): OpenApiDocument {
  const paths: Record<string, Record<string, unknown>> = {}
  const canonicalByShape = new Map<string, string>()
  for (const resource of resources) {
    for (const endpoint of resource.endpoints) {
      const shape = structuralKey(endpoint.path)
      const canonical = canonicalByShape.get(shape) ?? endpoint.path
      canonicalByShape.set(shape, canonical)

      const canonicalNames = pathParamNames(canonical)
      const renames: Record<string, string> = {}
      pathParamNames(endpoint.path).forEach((name, index) => {
        if (name !== canonicalNames[index]) renames[name] = canonicalNames[index]
      })

      const path = toOpenApiPath(canonical)
      paths[path] = {
        ...paths[path],
        [endpoint.method.toLowerCase()]: buildOperation(resource, endpoint, renames),
      }
    }
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'API pública DizPara',
      version: API_VERSION,
      description:
        'API REST para integrar o DizPara a Postman, N8N, Make ou aos seus sistemas. Autenticação por token Bearer ' +
        '(um por usuário). Toda ação consome a mesma cota e respeita os mesmos limites do seu plano que a ação equivalente no app. ' +
        'Guia completo no repositório do projeto: docs/api/README.md.',
    },
    servers: [{ url: API_BASE_URL, description: 'Produção' }],
    security: [{ bearerAuth: [] }],
    tags: resources.map((resource) => ({ name: resource.title, description: resource.description })),
    paths,
    components: COMPONENTS,
  }
}
