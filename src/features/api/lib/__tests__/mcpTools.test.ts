// @vitest-environment node
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { getScopeDef } from '../apiScopes'
import { buildMcpToolManifest, joinSentences, type McpToolDef } from '../mcpTools'
import { schemaForType } from '../openapi'
import { RESOURCE_DOCS } from '../reference'

// supabase/functions/_shared/mcp/tools.generated.ts é GERADO da MESMA referência tipada
// (lib/reference/*) que alimenta docs/api/openapi.json (ver openapi.test.ts) -- uma fonte
// só, então o manifesto de tools do MCP nunca diverge da API REST documentada.
// Mudou a referência? Regenere com:
//   UPDATE_MCP_TOOLS=1 pnpm exec vitest run src/features/api/lib/__tests__/mcpTools.test.ts

const GENERATED_FILE = new URL('../../../../../supabase/functions/_shared/mcp/tools.generated.ts', import.meta.url)
// docs/mcp/tools.json (Fase 7, documentação): mesmo manifesto, só pra leitura humana/referência
// externa -- nunca importado por código nenhum (o runtime Deno usa só o .ts acima).
const DOCS_TOOLS_FILE = new URL('../../../../../docs/mcp/tools.json', import.meta.url)

const manifest = buildMcpToolManifest(RESOURCE_DOCS)

function allEndpoints() {
  return RESOURCE_DOCS.flatMap((resource) => resource.endpoints)
}

function toolName(endpointId: string): string {
  return `dizpara_${endpointId.replaceAll('-', '_')}`
}

/**
 * Serializa o manifesto como o arquivo `.ts` commitado: self-contained (sem imports de
 * `src/`, Deno não resolve esse caminho a partir das Edge Functions), com a interface
 * `McpToolDef` redefinida localmente (mesmo shape de mcpTools.ts, duplicado de propósito).
 */
function serializeGeneratedFile(tools: McpToolDef[]): string {
  return `// GERADO por src/features/api/lib/mcpTools.ts a partir de RESOURCE_DOCS
// (src/features/api/lib/reference/*) -- não editar à mão. Mudou a referência? Regenere com:
//   UPDATE_MCP_TOOLS=1 pnpm exec vitest run src/features/api/lib/__tests__/mcpTools.test.ts
//
// Self-contained: sem imports de src/ (Deno não enxerga esse diretório a partir das Edge
// Functions). A interface McpToolDef abaixo é uma CÓPIA da definida em mcpTools.ts.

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
  pathParams: string[]
  queryParams: string[]
  bodyParams: string[]
}

export const MCP_TOOLS: McpToolDef[] = ${JSON.stringify(tools, null, 2)}
`
}

describe('buildMcpToolManifest', () => {
  it('todo endpoint de RESOURCE_DOCS vira exatamente uma tool, com nome dizpara_<id com _>', () => {
    const endpoints = allEndpoints()
    expect(manifest).toHaveLength(endpoints.length)
    const expectedNames = endpoints.map((endpoint) => toolName(endpoint.id)).sort()
    expect(manifest.map((tool) => tool.name).sort()).toEqual(expectedNames)
  })

  it('categoria da tool bate com getScopeDef(scope)?.kind, ou "read" quando scope é null', () => {
    expect(manifest.length).toBeGreaterThan(0)
    for (const tool of manifest) {
      const expected = tool.scope ? (getScopeDef(tool.scope)?.kind ?? 'read') : 'read'
      expect(tool.category, tool.name).toBe(expected)
    }
    // Sanidade: a referência real tem categorias além de "read" (ex. leads:write, campaigns:send,
    // leads:delete) -- sem isso o teste acima passaria mesmo se `category` fosse sempre 'read'.
    expect(manifest.some((tool) => tool.category !== 'read')).toBe(true)
    expect(manifest.some((tool) => tool.scope === null && tool.category === 'read')).toBe(true)
  })

  it('inputSchema é um object schema com as propriedades de path+query+body (schemaForType reaproveitado)', () => {
    const endpointByToolName = new Map(allEndpoints().map((endpoint) => [toolName(endpoint.id), endpoint]))
    expect(endpointByToolName.size).toBe(manifest.length)
    for (const tool of manifest) {
      const endpoint = endpointByToolName.get(tool.name)
      expect(endpoint, tool.name).toBeDefined()
      expect(tool.inputSchema.type, tool.name).toBe('object')
      // path+query+body -- NUNCA header (ver teste dedicado abaixo: tool MCP não tem canal
      // de HTTP header, e idempotência é derivada automaticamente pelo dispatcher).
      const visibleParams = endpoint!.params.filter((param) => param.in !== 'header')
      const properties = tool.inputSchema.properties as Record<string, unknown>
      expect(Object.keys(properties).sort(), tool.name).toEqual(visibleParams.map((param) => param.name).sort())
      for (const param of visibleParams) {
        expect(properties[param.name], `${tool.name}.${param.name}`).toEqual({
          ...schemaForType(param.type),
          description: param.description,
        })
      }
      expect(tool.inputSchema.required, tool.name).toEqual(
        visibleParams.filter((param) => param.required).map((param) => param.name),
      )
    }
    // Sanidade: existe ao menos um endpoint sem parâmetro nenhum (GET /me) -- prova que o
    // schema vazio ({} de propriedades, [] de required) também é coberto, não só o caso com params.
    expect(manifest.some((tool) => Object.keys(tool.inputSchema.properties as Record<string, unknown>).length === 0)).toBe(true)
  })

  it('params in:"header" (ex.: Idempotency-Key) nunca aparecem no inputSchema -- MCP não tem canal de HTTP header', () => {
    // leads-create tem um header Idempotency-Key opcional (idempotencyHeader() em reference/leads.ts)
    // MISTURADO com params de body reais -- prova que o filtro é por `.in`, não por nome literal,
    // e que ele não derruba os params legítimos da MESMA rota.
    const endpoint = allEndpoints().find((e) => e.id === 'leads-create')
    expect(endpoint, 'fixture desta rota mudou -- ajuste o teste').toBeDefined()
    const headerParamNames = endpoint!.params.filter((param) => param.in === 'header').map((param) => param.name)
    expect(headerParamNames, 'a rota leads-create precisa continuar tendo um param de header pra este teste fazer sentido').toContain(
      'Idempotency-Key',
    )
    const bodyParamNames = endpoint!.params.filter((param) => param.in === 'body').map((param) => param.name)
    expect(bodyParamNames.length).toBeGreaterThan(0)

    const tool = manifest.find((t) => t.name === toolName('leads-create'))
    expect(tool).toBeDefined()
    const properties = tool!.inputSchema.properties as Record<string, unknown>

    for (const headerName of headerParamNames) {
      expect(Object.keys(properties), `inputSchema não deve conter o header "${headerName}"`).not.toContain(headerName)
    }
    expect(tool!.inputSchema.required as string[], 'required não deve conter nenhum header').not.toContain('Idempotency-Key')
    // Os params de body da MESMA rota continuam presentes -- o filtro não derrubou nada além do header.
    for (const bodyName of bodyParamNames) {
      expect(Object.keys(properties), `inputSchema deveria conter o param de body "${bodyName}"`).toContain(bodyName)
    }

    // Nenhum tool do manifesto inteiro expõe um param de header, não só leads-create.
    for (const t of manifest) {
      const e = allEndpoints().find((candidate) => toolName(candidate.id) === t.name)!
      const headerNames = e.params.filter((param) => param.in === 'header').map((param) => param.name)
      for (const headerName of headerNames) {
        expect(Object.keys(t.inputSchema.properties as Record<string, unknown>), `${t.name} não deve expor "${headerName}"`).not.toContain(
          headerName,
        )
      }
    }
  })

  it('pathParams/queryParams/bodyParams batem com endpoint.params agrupados por .in (nunca incluem header)', () => {
    const endpointByToolName = new Map(allEndpoints().map((endpoint) => [toolName(endpoint.id), endpoint]))
    expect(manifest.length).toBeGreaterThan(0)
    for (const tool of manifest) {
      const endpoint = endpointByToolName.get(tool.name)
      expect(endpoint, tool.name).toBeDefined()
      expect(tool.pathParams, tool.name).toEqual(endpoint!.params.filter((p) => p.in === 'path').map((p) => p.name))
      expect(tool.queryParams, tool.name).toEqual(endpoint!.params.filter((p) => p.in === 'query').map((p) => p.name))
      expect(tool.bodyParams, tool.name).toEqual(endpoint!.params.filter((p) => p.in === 'body').map((p) => p.name))
      const headerNames = endpoint!.params.filter((p) => p.in === 'header').map((p) => p.name)
      for (const headerName of headerNames) {
        expect(tool.pathParams, `${tool.name}.pathParams não deve conter "${headerName}"`).not.toContain(headerName)
        expect(tool.queryParams, `${tool.name}.queryParams não deve conter "${headerName}"`).not.toContain(headerName)
        expect(tool.bodyParams, `${tool.name}.bodyParams não deve conter "${headerName}"`).not.toContain(headerName)
      }
    }
    // Sanidade: existe tool com 2+ pathParams (ex. groups_members_remove: id + lead_id) e tool
    // com bodyParams vazio (toda rota GET) -- os dois extremos que o dispatcher MCP precisa tratar.
    expect(manifest.some((tool) => tool.pathParams.length >= 2)).toBe(true)
    expect(manifest.some((tool) => tool.bodyParams.length === 0)).toBe(true)
  })

  it('description junta resumo e nota de cota como duas frases (". "), sem ponto duplicado nem ponto final inventado', () => {
    expect(joinSentences('Cria um lead (bloqueia duplicata)', 'Ocupa 1 vaga.')).toBe('Cria um lead (bloqueia duplicata). Ocupa 1 vaga.')
    expect(joinSentences('Termina com ponto.', 'Nota.')).toBe('Termina com ponto. Nota.')
    expect(joinSentences('Só o resumo', undefined)).toBe('Só o resumo')
    expect(joinSentences('Só o resumo', '   ')).toBe('Só o resumo')
    expect(joinSentences('', 'Só a nota.')).toBe('Só a nota.')

    // No manifesto real: tool com nota de cota tem as duas frases separadas; sem nota, só o resumo intacto.
    const endpointByToolName = new Map(allEndpoints().map((endpoint) => [toolName(endpoint.id), endpoint]))
    for (const tool of manifest) {
      const endpoint = endpointByToolName.get(tool.name)!
      if (endpoint.quotaNote) {
        expect(tool.description, tool.name).toContain(`. ${endpoint.quotaNote.trim()}`)
      } else {
        expect(tool.description, tool.name).toBe(endpoint.summary)
      }
    }
    expect(manifest.some((tool) => endpointByToolName.get(tool.name)!.quotaNote)).toBe(true)
  })

  it('nomes de tool são únicos', () => {
    const names = manifest.map((tool) => tool.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('o arquivo supabase/functions/_shared/mcp/tools.generated.ts commitado é idêntico ao gerado', () => {
    const generated = serializeGeneratedFile(manifest)
    if (process.env.UPDATE_MCP_TOOLS === '1') {
      writeFileSync(GENERATED_FILE, generated, 'utf-8')
    }
    expect(existsSync(GENERATED_FILE), 'tools.generated.ts não existe: rode com UPDATE_MCP_TOOLS=1').toBe(true)
    const committed = readFileSync(GENERATED_FILE, 'utf-8').replace(/\r\n/g, '\n')
    expect(committed, 'tools.generated.ts desatualizado: rode com UPDATE_MCP_TOOLS=1').toBe(generated)
  })

  it('docs/mcp/tools.json (referência humana) é idêntico ao gerado', () => {
    const generated = `${JSON.stringify(manifest, null, 2)}\n`
    if (process.env.UPDATE_MCP_TOOLS === '1') {
      writeFileSync(DOCS_TOOLS_FILE, generated, 'utf-8')
    }
    expect(existsSync(DOCS_TOOLS_FILE), 'docs/mcp/tools.json não existe: rode com UPDATE_MCP_TOOLS=1').toBe(true)
    const committed = readFileSync(DOCS_TOOLS_FILE, 'utf-8').replace(/\r\n/g, '\n')
    expect(committed, 'docs/mcp/tools.json desatualizado: rode com UPDATE_MCP_TOOLS=1').toBe(generated)
  })
})
