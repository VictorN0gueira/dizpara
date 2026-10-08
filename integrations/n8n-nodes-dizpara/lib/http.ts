import type { IDataObject, IExecuteFunctions, IHookFunctions, IHttpRequestOptions } from 'n8n-workflow'
import { DEFAULT_BASE_URL, joinUrl, normalizeBaseUrl, retryDelayMs, unwrapEnvelope, type RequestSpec } from './api'

// Cola entre a lógica pura (api.ts) e o HTTP do N8N. O token NUNCA passa por aqui: quem autentica é o N8N, pela credencial `dizParaApi`
// (httpRequestWithAuthentication), então ele não aparece em log, em item de saída nem no JSON do workflow.

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const REQUEST_TIMEOUT_MS = 70_000

export interface DizParaResult {
  data: unknown
  meta: Record<string, unknown>
  status: number
}

/** Lê a URL base da credencial e a normaliza (só https). Lança DizParaInputError se estiver errada. */
export async function readBaseUrl(ctx: IExecuteFunctions | IHookFunctions): Promise<string> {
  const credentials = await ctx.getCredentials('dizParaApi')
  const raw = typeof credentials.baseUrl === 'string' && credentials.baseUrl.trim() !== '' ? credentials.baseUrl : DEFAULT_BASE_URL
  return normalizeBaseUrl(raw)
}

/**
 * Faz UMA chamada à API pública. Repete só em 429, respeitando Retry-After (a requisição não foi processada, então é seguro); 5xx não é
 * repetido aqui — o "Retry on Fail" do N8N reenvia a MESMA Idempotency-Key. Resposta fora do envelope vira erro, nunca "sucesso" vazio.
 */
export async function dizParaRequest(
  ctx: IExecuteFunctions | IHookFunctions,
  baseUrl: string,
  spec: RequestSpec,
  extra: { qs?: IDataObject; idempotencyKey?: string } = {},
): Promise<DizParaResult> {
  for (let attempt = 0; ; attempt++) {
    const options: IHttpRequestOptions = {
      method: spec.method,
      url: joinUrl(baseUrl, spec.path),
      qs: { ...(spec.qs ?? {}), ...(extra.qs ?? {}) },
      body: spec.body as IDataObject | undefined,
      json: true,
      returnFullResponse: true,
      ignoreHttpStatusErrors: true,
      // A API nunca redireciona: um 3xx seria um desvio, e o header Authorization não pode seguir para outro host.
      disableFollowRedirect: true,
      // O servidor mata a requisição aos 60 s (workerTimeoutMs); sem teto o nó ficaria pendurado se a conexão cair.
      timeout: REQUEST_TIMEOUT_MS,
      headers: extra.idempotencyKey ? { 'Idempotency-Key': extra.idempotencyKey } : {},
    }
    const response = (await ctx.helpers.httpRequestWithAuthentication.call(ctx, 'dizParaApi', options)) as {
      body: unknown
      statusCode: number
      headers?: Record<string, unknown>
    }
    const wait = retryDelayMs(response.statusCode, response.headers, attempt)
    if (wait !== null) {
      await sleep(wait)
      continue
    }
    const { data, meta } = unwrapEnvelope(response.body, response.statusCode)
    return { data, meta, status: response.statusCode }
  }
}
