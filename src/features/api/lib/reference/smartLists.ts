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

const idempotencyParam: ApiParamDoc = {
  name: 'Idempotency-Key',
  in: 'header',
  type: 'string',
  required: false,
  description:
    'Opcional: um valor único por operação (ex.: um UUID). Repetir a mesma requisição com a mesma chave devolve a resposta original sem executar nada de novo.',
}

// Descrições de CRIAÇÃO: falam de default (cor padrão, lista nasce sem regra). Não
// servem pra PATCH -- ver updateColorParam/updateFiltersParam abaixo, que falam de
// "omitido = mantém o valor atual" em vez de default de criação.
const colorParam: ApiParamDoc = {
  name: 'color',
  in: 'body',
  type: 'string',
  required: false,
  description: 'Cor da lista no formato `#RRGGBB` (6 dígitos hexadecimais), como `#10B981`. Padrão `#3B82F6`.',
}

const filtersParam: ApiParamDoc = {
  name: 'filters',
  in: 'body',
  type: 'object',
  required: false,
  description:
    'Regras da lista: `{ "operator": "AND", "rules": [{ "field": ..., "op": ..., "value": ... }] }`. O `operator` só aceita `AND` (ou pode ser omitido). Campos e operadores aceitos são os mesmos de `GET /smart-lists/:id/leads` -- veja a descrição daquela rota. Sem `filters`, a lista nasce sem nenhuma regra (`{ "operator": "AND", "rules": [] }`, `lead_count: 0`). Cada regra aceita no máximo 200 caracteres de valor; até 20 regras por lista.',
}

// Descrições de EDIÇÃO (PATCH): "omitido" aqui significa "mantém o valor atual", não
// um default de criação -- diferente de colorParam/filtersParam acima.
const updateColorParam: ApiParamDoc = {
  name: 'color',
  in: 'body',
  type: 'string',
  required: false,
  description: 'Nova cor da lista no formato `#RRGGBB` (6 dígitos hexadecimais), como `#10B981`. Omitido = mantém a cor atual.',
}

const updateFiltersParam: ApiParamDoc = {
  name: 'filters',
  in: 'body',
  type: 'object',
  required: false,
  description:
    'Novas regras da lista: `{ "operator": "AND", "rules": [{ "field": ..., "op": ..., "value": ... }] }`. O `operator` só aceita `AND` (ou pode ser omitido). Campos e operadores aceitos são os mesmos de `GET /smart-lists/:id/leads` -- veja a descrição daquela rota. Quando enviado, SUBSTITUI todas as regras atuais (não há mesclagem com as regras existentes); omitido = mantém as regras atuais. Cada regra aceita no máximo 200 caracteres de valor; até 20 regras por lista.',
}

const smartListNotFoundError = {
  status: 404,
  code: 'not_found',
  when: 'Não existe uma lista com esse `id` na sua organização.',
}

const smartListPlanLimitError = {
  status: 402,
  code: 'plan_limit_reached',
  when: 'A organização está no plano Básico. Smart Lists exigem o plano Starter ou superior -- a mesma trava do botão Nova lista do app.',
}

const NEW_SMART_LIST_ID = '4e9b7a21-6d38-4f05-9c82-1b5e0a7d3c64'

const createRequestExample = {
  name: 'Leads de São Paulo com score alto',
  color: '#10B981',
  filters: {
    operator: 'AND',
    rules: [
      { field: 'city', op: 'eq', value: 'São Paulo' },
      { field: 'lead_score', op: 'gte', value: '60' },
    ],
  },
}

export const smartListsDoc: ApiResourceDoc = {
  id: 'smart-lists',
  title: 'Listas inteligentes',
  description:
    'Listas de leads montadas por regras (cidade, tag, score, status…) que se atualizam sozinhas conforme os leads mudam. Pela API você lista, lê, cria, edita e exclui listas inteligentes -- os mesmos botões Nova lista/Editar/Excluir do app. Criar e editar exigem o plano Starter ou superior (o plano Básico não tem Smart Lists); excluir não tem essa trava, mas só proprietários e administradores podem. O usuário dono do token precisa ter a permissão Listas Inteligentes.',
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
    {
      id: 'smart-lists-create',
      method: 'POST',
      path: '/smart-lists',
      scope: 'smartlists:write',
      rateClass: 'write',
      idempotency: 'optional',
      summary: 'Cria uma smart list (bloqueado no plano Básico)',
      description:
        'Cria uma smart list vazia ou já com regras, do mesmo jeito que o botão Nova lista do app. Só `name` é obrigatório; sem `filters`, a lista nasce sem nenhuma regra (`lead_count: 0` na resposta). As regras em `filters` passam pela MESMA validação que `GET /smart-lists/:id/leads` usa para avaliá-las depois -- veja os campos e operadores aceitos na descrição daquela rota -- e um filtro que a API não saiba avaliar devolve 422 em vez de ser salvo: a lista nunca é criada com uma regra que a própria API depois não consiga reler. Não existe trava de nome único nem limite de quantidade de listas: várias podem ter o mesmo nome. Disponível a partir do plano Starter; no plano Básico esta rota devolve 402, assim como editar e os botões equivalentes do app.',
      successStatus: 201,
      params: [
        idempotencyParam,
        { name: 'name', in: 'body', type: 'string', required: true, description: 'Nome da lista, de 2 a 50 caracteres.' },
        colorParam,
        filtersParam,
      ],
      requestExample: createRequestExample,
      responseExample: {
        id: NEW_SMART_LIST_ID,
        name: createRequestExample.name,
        color: createRequestExample.color,
        filters: createRequestExample.filters,
        created_by: '9a4c2d10-6b1e-4f3a-8c57-2d9e0b7f1a44',
        created_at: '2026-10-22T09:15:40.112Z',
        updated_at: '2026-10-22T09:15:40.112Z',
        lead_count: 18,
      },
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: 'Corpo inválido: `name` ausente ou fora de 2 a 50 caracteres, `color` fora do formato `#RRGGBB`, `filters` que não é um objeto, ou campo desconhecido. `error.details` lista cada campo com o problema.',
        },
        smartListPlanLimitError,
        {
          status: 422,
          code: 'unprocessable',
          when: 'Os `filters` enviados têm uma regra que a API não consegue avaliar (campo, operador ou valor fora do esperado, mais de 20 regras, ou `operator` diferente de `AND`). `error.details.rule` traz o número da regra quando aplicável, a partir de 1. Nada é criado.',
        },
      ],
    },
    {
      id: 'smart-lists-update',
      method: 'PATCH',
      path: '/smart-lists/:id',
      scope: 'smartlists:write',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Altera nome, cor ou filtros de uma smart list (bloqueado no plano Básico)',
      description:
        'Altera só os campos enviados (envie ao menos um). As regras de `filters`, quando enviadas, substituem TODAS as regras atuais (não há mesclagem) e passam pela mesma validação da criação -- um filtro que a API não saiba avaliar é recusado com 422 e nada é alterado. A resposta não traz `lead_count` (diferente de `GET /smart-lists/:id` e da criação): consulte `GET /smart-lists/:id` depois de editar `filters` se precisar da contagem atualizada. Disponível a partir do plano Starter; no plano Básico esta rota devolve 402, mesmo para uma lista criada antes do downgrade.',
      successStatus: 200,
      params: [
        idParam,
        { name: 'name', in: 'body', type: 'string', required: false, description: 'Novo nome, de 2 a 50 caracteres.' },
        updateColorParam,
        updateFiltersParam,
      ],
      requestExample: { name: 'Clínicas do Recife com WhatsApp (ativas)', color: '#10B981' },
      responseExample: {
        ...smartListExample,
        name: 'Clínicas do Recife com WhatsApp (ativas)',
        color: '#10B981',
        updated_at: '2026-10-22T10:02:15.447Z',
      },
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: 'O `id` não é um UUID válido, o corpo veio vazio (nenhum campo para alterar), tem campo desconhecido, ou `name`/`color`/`filters` fora do formato esperado (mesmas regras da criação).',
        },
        smartListPlanLimitError,
        smartListNotFoundError,
        {
          status: 422,
          code: 'unprocessable',
          when: '`filters` foi enviado com uma regra que a API não consegue avaliar (mesmas regras da criação). `error.details.rule` traz o número da regra quando aplicável. Nada é alterado.',
        },
      ],
    },
    {
      id: 'smart-lists-delete',
      method: 'DELETE',
      path: '/smart-lists/:id',
      scope: 'smartlists:write',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Exclui uma smart list (apenas proprietários e administradores)',
      description:
        'Exclui a smart list. Diferente de criar e editar, excluir NÃO é bloqueado no plano Básico -- só exige que o dono do token seja proprietário ou administrador da organização, mesma regra da tela (um member com token `smartlists:write` recebe 403, mesmo tendo a permissão Listas Inteligentes). Uma smart list usada como público de uma campanha recorrente pode ser excluída sem problema: a recorrência continua rodando com as regras que já tinha congelado no momento em que foi criada, sem depender da lista continuar existindo.',
      successStatus: 200,
      params: [idParam],
      responseExample: { id: SMART_LIST_ID, deleted: true },
      errors: [
        { status: 400, code: 'invalid_request', when: 'O `id` não é um UUID válido.' },
        {
          status: 403,
          code: 'forbidden',
          when: 'O dono do token não é proprietário nem administrador da organização.',
        },
        smartListNotFoundError,
      ],
    },
  ],
}
