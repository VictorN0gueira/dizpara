// Tipos da referência da API (aba "Referência"). O renderizador (components/
// reference/*) e os geradores de exemplo (lib/codeSamples.ts) consomem estas
// estruturas; o CONTEÚDO (um arquivo por recurso em lib/reference/) é preenchido
// à parte e agregado em lib/reference/index.ts.

export type ApiParamLocation = 'path' | 'query' | 'body' | 'header'

export interface ApiParamDoc {
  name: string
  in: ApiParamLocation
  /** Tipo em texto livre: "string", "integer", "uuid", "string[]", "object"... */
  type: string
  required: boolean
  description: string
}

export interface ApiErrorDoc {
  status: number
  /** Código estável do envelope de erro (`error.code`). */
  code: string
  /** Quando acontece, em português. */
  when: string
}

export type ApiHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** Classe de rate limit da rota (define o limite por minuto de cada plano). */
export type ApiRateClass = 'read' | 'write' | 'send'

export type ApiIdempotency = 'none' | 'optional' | 'required'

export interface ApiEndpointDoc {
  /** Identificador estável e único (âncora da página): ex. "leads-create". */
  id: string
  method: ApiHttpMethod
  /** Caminho sob /v1 com parâmetros `:nome`: "/leads/:id". */
  path: string
  /** Escopo exigido; null = qualquer token válido (ex.: GET /me). */
  scope: string | null
  rateClass: ApiRateClass
  idempotency: ApiIdempotency
  /** Uma linha. */
  summary: string
  description: string
  /** Status HTTP de sucesso (200, 201, 202). */
  successStatus: number
  params: ApiParamDoc[]
  /** Corpo de exemplo (POST/PUT/PATCH). */
  requestExample?: unknown
  /** Conteúdo de `data` na resposta de sucesso (o envelope é montado pela UI). */
  responseExample: unknown
  /**
   * Chaves extras de `meta` da resposta de sucesso, além de `request_id` (e de `has_more`/`next_cursor`, que
   * as rotas com parâmetro `cursor` já ganham sozinhas): ex. `truncated`, `system_status_keys`, `total_leads`.
   */
  responseMeta?: Record<string, unknown>
  errors: ApiErrorDoc[]
  /** Ex.: "Consome 1 captura da cota mensal de leads do plano." */
  quotaNote?: string
}

export interface ApiResourceDoc {
  id: string
  title: string
  description: string
  endpoints: ApiEndpointDoc[]
}
