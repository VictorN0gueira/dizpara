import type { ApiParamDoc, ApiResourceDoc } from '../apiReference.types'
import { EXPORT_DESCRIPTION_NOTE, EXPORT_PERMISSION_ERROR, EXPORT_SUMMARY_SUFFIX } from './exportPermission'

const SMART_LIST_ID = '6b0f3c1e-8a52-4d7b-9e41-2f5a7c90d3b8'

// Lista de exemplo: as 3 regras casam com o lead de exemplo abaixo.
const smartListExample = {
  id: SMART_LIST_ID,
  name: 'Clínicas do Recife com WhatsApp',
  color: '#3B82F6',
  filters: {
    operator: 'AND',
    rules: [
      { field: 'city', op: 'contains', value: 'Recife' },
      { field: 'has_phone', op: 'eq', value: 'true' },
      { field: 'lead_score', op: 'gte', value: '50' },
    ],
  },
  created_by: '9a4c2d10-6b1e-4f3a-8c57-2d9e0b7f1a44',
  created_at: '2026-09-21T14:05:12.331Z',
  updated_at: '2026-09-28T09:41:55.120Z',
}

const leadExample = {
  id: '2c8e5a17-9d34-4b60-a1f7-3e6b0d9c4a52',
  name: 'Clínica Sorriso Recife',
  email: 'contato@clinicasorriso.com.br',
  phone: '5581999990001',
  category: 'Dentista',
  address: 'Rua da Aurora, 410 - Boa Vista, Recife - PE',
  city: 'Recife',
  state: 'PE',
  website: 'https://clinicasorriso.com.br',
  rating: 4.8,
  review_count: 213,
  business_status: 'OPERATIONAL',
  cnpj: null,
  company_name: null,
  company_size: null,
  company_cnae: null,
  company_state: null,
  company_status: null,
  company_legal_nature: null,
  company_founded_at: null,
  company_capital_social: null,
  company_tax_regime: null,
  source: 'api',
  source_id: null,
  status: 'qualificado',
  tags: ['clinica', 'whatsapp-ok'],
  notes: null,
  custom_fields: {},
  lead_score: 72,
  assigned_to: null,
  created_by: '9a4c2d10-6b1e-4f3a-8c57-2d9e0b7f1a44',
  whatsapp_valid: true,
  whatsapp_validated_at: '2026-09-29T11:20:05.000Z',
  unsubscribed_email: false,
  unsubscribed_whatsapp: false,
  unsubscribed_at: null,
  unsubscribed_reason: null,
  consent_given: false,
  consent_at: null,
  created_at: '2026-09-29T11:18:42.337Z',
}

const idParam: ApiParamDoc = {
  name: 'id',
  in: 'path',
  type: 'uuid',
  required: true,
  description: 'ID da lista inteligente (campo `id` de `GET /smart-lists`).',
}

const limitParam: ApiParamDoc = {
  name: 'limit',
  in: 'query',
  type: 'integer',
  required: false,
  description: 'Quantidade de itens por página, de 1 a 200. Padrão: 50.',
}

const cursorParam: ApiParamDoc = {
  name: 'cursor',
  in: 'query',
  type: 'string',
  required: false,
  description: 'Valor de `meta.next_cursor` da página anterior, para buscar a próxima. Omita na primeira página.',
}

export const smartListsDoc: ApiResourceDoc = {
  id: 'smart-lists',
  title: 'Listas inteligentes',
  description:
    'Listas de leads montadas por regras (cidade, tag, score, status…) que se atualizam sozinhas conforme os leads mudam. A API é somente leitura: criar e editar listas é feito no app. O usuário dono do token precisa ter a permissão Listas Inteligentes.',
  endpoints: [
    {
      id: 'smart-lists-list',
      method: 'GET',
      path: '/smart-lists',
      scope: 'smartlists:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Lista as smart lists da organização (mais recentes primeiro)',
      description:
        'Devolve as listas inteligentes da organização, da mais recente para a mais antiga, cada uma com suas regras em `filters` (sempre combinadas com E: o lead precisa casar com todas). ' +
        'Esta rota não calcula quantos leads cada lista tem — para isso use `GET /smart-lists/:id`. A resposta é paginada: continue com `meta.next_cursor` enquanto `meta.has_more` for `true`.',
      successStatus: 200,
      params: [limitParam, cursorParam],
      responseExample: [smartListExample],
      errors: [
        { status: 400, code: 'invalid_request', when: '`limit` fora do intervalo de 1 a 200 ou `cursor` inválido.' },
      ],
    },
    {
      id: 'smart-lists-get',
      method: 'GET',
      path: '/smart-lists/:id',
      scope: 'smartlists:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Detalhe de uma smart list: regras e quantidade de leads que casam hoje',
      description:
        'Devolve a lista com suas regras e o campo `lead_count`: quantos leads casam com ela neste momento. A contagem usa o mesmo recorte do app — leads da sua organização com status diferente de `descartado` e sem as oportunidades do Radar ainda pendentes ou recusadas. ' +
        'Uma lista sem nenhuma regra tem `lead_count` 0. Se a lista tiver uma regra que a API não sabe avaliar, `lead_count` vem `null` (em vez de um erro) e a rota continua devolvendo os dados da lista. Veja as regras aceitas em `GET /smart-lists/:id/leads`.',
      successStatus: 200,
      params: [idParam],
      responseExample: { ...smartListExample, lead_count: 37 },
      errors: [
        { status: 400, code: 'invalid_request', when: 'O `id` não é um UUID válido.' },
        { status: 404, code: 'not_found', when: 'Não existe uma lista com esse `id` na sua organização.' },
      ],
    },
    {
      id: 'smart-lists-leads-list',
      method: 'GET',
      path: '/smart-lists/:id/leads',
      scope: 'smartlists:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: `Leads que casam com as regras da smart list (mais recentes primeiro, paginado)${EXPORT_SUMMARY_SUFFIX}`,
      description:
        'Devolve os leads que casam com **todas** as regras da lista, do mais recente para o mais antigo. Cada lead tem os mesmos campos de `GET /leads`, exceto `is_favorite`, que não vem nesta rota. Leads com status `descartado` e oportunidades do Radar ainda pendentes ou recusadas nunca entram, mesmo que uma regra os peça. ' +
        'Campos e operadores aceitos nas regras: `status` e `source` (`eq`, `neq`); `lead_score` (`gte`, `lte`, com valor numérico); `tags` (`contains`, `not_contains`); `city` e `state` (`contains`, `eq`, sem diferenciar maiúsculas de minúsculas); `has_email`, `has_phone`, `is_favorite`, `unsubscribed_email` e `unsubscribed_whatsapp` (`eq`, com valor `true` ou `false`; `is_favorite` usa os favoritos do dono do token). ' +
        'Uma lista sem regras devolve resultado vazio (nunca a base inteira). A API é mais rigorosa que o app: regra que ela não sabe avaliar (campo ou operador desconhecido, valor vazio ou com mais de 200 caracteres, mais de 20 regras, operador de combinação diferente de E) gera 422 em vez de ser ignorada, porque ignorar alargaria o resultado.' +
        EXPORT_DESCRIPTION_NOTE,
      successStatus: 200,
      params: [idParam, limitParam, cursorParam],
      responseExample: [leadExample],
      errors: [
        { status: 400, code: 'invalid_request', when: 'O `id` não é um UUID válido, ou `limit`/`cursor` são inválidos.' },
        EXPORT_PERMISSION_ERROR,
        { status: 404, code: 'not_found', when: 'Não existe uma lista com esse `id` na sua organização.' },
        {
          status: 422,
          code: 'unprocessable',
          when: 'A lista tem uma regra que a API não consegue avaliar (`error.details.rule` traz o número da regra, a partir de 1) ou usa o filtro `is_favorite` com mais de 150 favoritos.',
        },
      ],
    },
  ],
}
