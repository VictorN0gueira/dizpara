import { describe, expect, it } from 'vitest'
import { IDEMPOTENCY_EXAMPLE_KEY, TOKEN_PLACEHOLDER } from '../apiConstants'
import type { ApiEndpointDoc } from '../apiReference.types'
import { buildCurl, buildN8n, buildPostman, sampleFromEndpoint, type SampleRequest } from '../codeSamples'

const REAL_TOKEN = `dzp_live_${'ab12cd34'.repeat(8)}`

const POST_LEAD: SampleRequest = {
  method: 'POST',
  path: '/leads',
  body: { name: "Padaria do Zé's", phone: '+5581999990000' },
  idempotency: 'optional',
}

const DISPATCH: SampleRequest = { method: 'POST', path: '/campaigns/:id/dispatch', idempotency: 'required' }

function occurrences(text: string, part: string): number {
  return text.split(part).length - 1
}

describe('buildCurl', () => {
  it('GET simples: sem -X, sem corpo, com Authorization e URL base', () => {
    const curl = buildCurl({ method: 'GET', path: '/me' })
    expect(curl).toBe(`curl 'https://api.dizpara.com/v1/me' \\\n  -H 'Authorization: Bearer ${TOKEN_PLACEHOLDER}'`)
  })

  it('POST com corpo: -X POST, Content-Type e -d com o JSON', () => {
    const curl = buildCurl(POST_LEAD)
    expect(curl).toContain("-X POST 'https://api.dizpara.com/v1/leads'")
    expect(curl).toContain("-H 'Content-Type: application/json'")
    expect(curl).toContain('"phone": "+5581999990000"')
  })

  it("escapa aspas simples do corpo pro shell ('  ->  '\\'')", () => {
    expect(buildCurl(POST_LEAD)).toContain("Padaria do Zé'\\''s")
  })

  it('parâmetro de caminho vira placeholder em maiúsculas (nunca {} nem :)', () => {
    const curl = buildCurl(DISPATCH)
    expect(curl).toContain("/campaigns/ID/dispatch'")
    expect(curl).not.toContain(':id')
    expect(curl).not.toContain('{')
  })

  it('Idempotency-Key só aparece quando é obrigatória', () => {
    expect(buildCurl(DISPATCH)).toContain(`Idempotency-Key: ${IDEMPOTENCY_EXAMPLE_KEY}`)
    expect(buildCurl(POST_LEAD)).not.toContain('Idempotency-Key')
  })

  it('só os parâmetros de query OBRIGATÓRIOS entram na URL', () => {
    const curl = buildCurl({
      method: 'GET',
      path: '/leads',
      params: [
        { name: 'q', in: 'query', type: 'string', required: true, description: '' },
        { name: 'limit', in: 'query', type: 'integer', required: false, description: '' },
      ],
    })
    expect(curl).toContain("/leads?q=VALOR'")
    expect(curl).not.toContain('limit')
  })
})

describe('o token nunca vaza fora do lugar certo', () => {
  it('sem token informado, todos os exemplos usam o placeholder e nenhum hex longo', () => {
    for (const text of [buildCurl(POST_LEAD), buildPostman(POST_LEAD), buildN8n(POST_LEAD).steps]) {
      expect(text).toContain(TOKEN_PLACEHOLDER)
      expect(text).not.toMatch(/dzp_live_[0-9a-f]{64}/)
    }
  })

  it('o JSON do nó do N8N nunca carrega o token (a credencial é criada no N8N)', () => {
    const withToken = buildN8n({ ...POST_LEAD, token: REAL_TOKEN })
    expect(withToken.nodeJson).not.toContain(REAL_TOKEN)
    expect(withToken.nodeJson).not.toContain('Bearer')
    expect(withToken.nodeJson).not.toContain(TOKEN_PLACEHOLDER)
  })

  it('com token real: aparece exatamente UMA vez em cada exemplo e o placeholder some', () => {
    const request = { ...POST_LEAD, token: REAL_TOKEN }
    for (const text of [buildCurl(request), buildPostman(request), buildN8n(request).steps]) {
      expect(occurrences(text, REAL_TOKEN)).toBe(1)
      expect(text).not.toContain(TOKEN_PLACEHOLDER)
    }
  })
})

describe('buildPostman', () => {
  it('descreve método, URL, Authorization Bearer e corpo JSON', () => {
    const text = buildPostman(POST_LEAD)
    expect(text).toContain('Método: POST')
    expect(text).toContain('URL: https://api.dizpara.com/v1/leads')
    expect(text).toContain('Authorization → Type: Bearer Token')
    expect(text).toContain('Body → raw → JSON')
  })

  it('mantém o :param nativo do Postman e explica as Path Variables', () => {
    const text = buildPostman(DISPATCH)
    expect(text).toContain('/campaigns/:id/dispatch')
    expect(text).toContain('Path Variables: id = VALOR')
  })
})

describe('buildN8n', () => {
  it('gera um nó HTTP Request válido (JSON parseável) com método, URL e corpo', () => {
    const { nodeJson } = buildN8n(POST_LEAD)
    const node = JSON.parse(nodeJson).nodes[0]
    expect(node.type).toBe('n8n-nodes-base.httpRequest')
    expect(node.parameters).toMatchObject({
      method: 'POST',
      url: 'https://api.dizpara.com/v1/leads',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendBody: true,
      specifyBody: 'json',
    })
    expect(JSON.parse(node.parameters.jsonBody)).toEqual(POST_LEAD.body)
  })

  it('GET não envia corpo; rota com idempotência obrigatória envia o header', () => {
    expect(JSON.parse(buildN8n({ method: 'GET', path: '/me' }).nodeJson).nodes[0].parameters.sendBody).toBeUndefined()
    const dispatch = JSON.parse(buildN8n(DISPATCH).nodeJson).nodes[0].parameters
    expect(dispatch.headerParameters.parameters[0]).toEqual({ name: 'Idempotency-Key', value: IDEMPOTENCY_EXAMPLE_KEY })
  })

  it('o passo a passo cita Header Auth e a credencial Authorization', () => {
    const { steps } = buildN8n(POST_LEAD)
    expect(steps).toContain('Header Auth')
    expect(steps).toContain('Name = Authorization')
  })
})

describe('sampleFromEndpoint', () => {
  it('converte um endpoint da referência na requisição de exemplo', () => {
    const endpoint: ApiEndpointDoc = {
      id: 'leads-create', method: 'POST', path: '/leads', scope: 'leads:write', rateClass: 'write',
      idempotency: 'optional', summary: 'Cria um lead', description: '', successStatus: 201,
      params: [], requestExample: { name: 'X' }, responseExample: {}, errors: [],
    }
    expect(sampleFromEndpoint(endpoint)).toMatchObject({ method: 'POST', path: '/leads', body: { name: 'X' }, idempotency: 'optional' })
  })
})
