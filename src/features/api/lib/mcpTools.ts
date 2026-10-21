import type { ApiResourceDoc } from './apiReference.types'
import { getScopeDef } from './apiScopes'
import { schemaForType } from './openapi'

// Deriva o manifesto de tools do servidor MCP a partir da MESMA referência tipada
// (lib/reference/*) que alimenta docs/api/openapi.json (ver openapi.ts) -- uma fonte só,
// então o que o MCP expõe nunca diverge da API REST pública documentada.
//
// O resultado é serializado para supabase/functions/_shared/mcp/tools.generated.ts
// (arquivo gerado, commitado, self-contained -- Deno não resolve imports de src/) pelo
// teste __tests__/mcpTools.test.ts, no mesmo padrão UPDATE_X=1 do openapi.json.

export interface McpToolDef {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  category: 'read' | 'write' | 'action' | 'danger' | 'admin'
  scope: string | null
  rateClass: 'read' | 'write' | 'send'
  idempotency: 'none' | 'optional' | 'required'
  method: string
  path: string
  /**
   * Nomes dos params do endpoint agrupados por `.in` (path/query/body) -- nunca inclui `header`,
   * mesmo filtro de `visibleParams` abaixo. Existem especificamente para o dispatcher MCP
   * (`_shared/mcp/dispatch.ts`, Task 4) não precisar adivinhar onde cada argumento "mora" na URL:
   * ele interpola `pathParams` no template de `path`, manda `queryParams` pra querystring e o
   * resto (`bodyParams`) pro corpo -- sem isso teria que reler `RESOURCE_DOCS`, que não existe do
   * lado Deno das Edge Functions.
   */
  pathParams: string[]
  queryParams: string[]
  bodyParams: string[]
}

/**
 * Junta o resumo e a nota de cota como duas frases. O resumo é "uma linha" sem ponto final (ex.
 * "... por telefone/site)") e a nota começa com maiúscula: um espaço só colava as duas numa frase
 * corrida. Põe ". " entre partes, sem duplicar o ponto de uma parte que já termina em pontuação e
 * sem inventar ponto final quando só existe uma parte.
 */
export function joinSentences(...parts: Array<string | undefined>): string {
  const present = parts.map((part) => part?.trim() ?? '').filter((part) => part !== '')
  return present.reduce((text, part) => (text === '' ? part : `${text}${/[.!?]$/.test(text) ? ' ' : '. '}${part}`), '')
}

/**
 * Um tool MCP por endpoint. path+query+body ficam achatados no MESMO objeto de
 * `inputSchema.properties`: um tool call não distingue onde cada argumento "mora" na URL
 * (path, query ou body) -- só o dispatcher (_shared/mcp/dispatch.ts, Task 4) remonta isso
 * na hora de reaproveitar o roteador da API REST.
 *
 * Params `in: 'header'` (ex.: o `Idempotency-Key` opcional de várias rotas de escrita) NUNCA
 * entram no schema: um tool call de MCP não tem canal de HTTP header, e a idempotência é
 * derivada automaticamente pelo dispatcher (deriveIdempotencyKey) -- um agente de IA nunca
 * deveria precisar saber que esse conceito existe, muito menos ver uma propriedade chamada
 * literalmente "Idempotency-Key" no schema. `_idempotency_key` continua existindo como
 * escape hatch NÃO documentado (de propósito) que um chamador pode passar em `arguments`
 * mesmo sem aparecer aqui -- isso é tratado pelo dispatcher, não por este gerador.
 */
export function buildMcpToolManifest(resources: ApiResourceDoc[]): McpToolDef[] {
  return resources.flatMap((resource) =>
    resource.endpoints.map((endpoint): McpToolDef => {
      const visibleParams = endpoint.params.filter((param) => param.in !== 'header')
      return {
        name: `dizpara_${endpoint.id.replaceAll('-', '_')}`,
        description: joinSentences(endpoint.summary, endpoint.quotaNote),
        inputSchema: {
          type: 'object',
          properties: Object.fromEntries(
            visibleParams.map((param) => [
              param.name,
              { ...schemaForType(param.type), description: param.description },
            ]),
          ),
          required: visibleParams.filter((param) => param.required).map((param) => param.name),
        },
        // scope null (ex.: GET /me) = qualquer token válido = categoria "read" por padrão.
        // getScopeDef nunca deveria devolver undefined pra um scope da referência real (há
        // teste de paridade em apiScopes.ts garantindo isso), mas o fallback cobre o caso
        // defensivo sem lançar.
        category: endpoint.scope ? (getScopeDef(endpoint.scope)?.kind ?? 'read') : 'read',
        scope: endpoint.scope,
        rateClass: endpoint.rateClass,
        idempotency: endpoint.idempotency,
        method: endpoint.method,
        path: endpoint.path,
        pathParams: endpoint.params.filter((param) => param.in === 'path').map((param) => param.name),
        queryParams: endpoint.params.filter((param) => param.in === 'query').map((param) => param.name),
        bodyParams: endpoint.params.filter((param) => param.in === 'body').map((param) => param.name),
      }
    }),
  )
}
