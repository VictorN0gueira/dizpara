import type { ApiParamDoc, ApiResourceDoc } from '../apiReference.types'
import { EXPORT_DESCRIPTION_NOTE, EXPORT_PERMISSION_ERROR, EXPORT_SUMMARY_SUFFIX } from './exportPermission'

// Referência dos grupos de LEADS (listas manuais do app). Fonte da verdade:
// supabase/functions/_shared/api/routes/groups.ts. Não confundir com os grupos
// do WhatsApp, que são outro recurso.

const GROUP_ID = '3a9c5e17-8b24-4d60-a7f3-0e1b6d9c4825'
const LEAD_ID = 'c4a1f0b8-2e69-4d37-9b85-1a7e6c3d8f02'
const LEAD_ID_2 = '9e3d7b21-6a54-4c08-8f19-d2b5a4e7c610'
const LEAD_ID_3 = '5d8f2c63-1a90-4b7e-a3c4-8e6f1d9b2a07'
const OWNER_ID = '2f6a8d10-5c47-4e93-b1a8-6d3e9f20c7a5'

const GROUP_ICONS_TEXT =
  '`UsersThree` (padrão), `Star`, `Crown`, `Lightning`, `Heart`, `Tag`, `Briefcase`, `Buildings`, `ShoppingBag`, `Trophy`, `Globe` ou `Rocket`'

const groupIdParam: ApiParamDoc = {
  name: 'id',
  in: 'path',
  type: 'uuid',
  required: true,
  description: 'ID do grupo (campo `id` devolvido por `GET /groups`).',
}

const limitParam: ApiParamDoc = {
  name: 'limit',
  in: 'query',
  type: 'integer',
  required: false,
  description: 'Itens por página, de 1 a 200 (padrão 50).',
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

const descriptionParam: ApiParamDoc = {
  name: 'description',
  in: 'body',
  type: 'string | null',
  required: false,
  description: 'Descrição do grupo, até 200 caracteres. Texto vazio ou `null` deixa o grupo sem descrição.',
}

const colorParam: ApiParamDoc = {
  name: 'color',
  in: 'body',
  type: 'string',
  required: false,
  description: 'Cor do grupo no formato `#RRGGBB` (6 dígitos hexadecimais), como `#F59E0B`. Padrão `#09C0E0`.',
}

const iconParam: ApiParamDoc = {
  name: 'icon',
  in: 'body',
  type: 'string',
  required: false,
  description: `Ícone do grupo: ${GROUP_ICONS_TEXT}.`,
}

const groupExample = {
  id: GROUP_ID,
  name: 'Clientes VIP Recife',
  description: 'Clientes com mais de 3 projetos fechados',
  color: '#F59E0B',
  icon: 'Crown',
  created_at: '2026-09-18T14:05:22.31+00:00',
  updated_at: '2026-09-18T14:05:22.31+00:00',
  member_count: 14,
}

const secondGroupExample = {
  id: 'e51d2a94-0b7c-4f83-96a1-4c8d3b7e5f20',
  name: 'Dentistas da Zona Sul',
  description: null,
  color: '#09C0E0',
  icon: 'UsersThree',
  created_at: '2026-09-02T10:30:00.5+00:00',
  updated_at: '2026-09-02T10:30:00.5+00:00',
  member_count: 87,
}

// Lead como a API o devolve (mesmas colunas de GET /leads, sem is_favorite).
function leadExample(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: LEAD_ID,
    name: 'Clínica Odontosorriso',
    email: 'contato@odontosorriso.com.br',
    phone: '5581999990001',
    category: 'Dentista',
    address: 'Av. Conselheiro Aguiar, 2333 - Boa Viagem, Recife - PE',
    city: 'Recife',
    state: 'PE',
    website: 'https://www.odontosorriso.com.br',
    rating: 4.8,
    review_count: 212,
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
    source: 'google_maps',
    source_id: 'ChIJ8xQ2lLkZqwcRn3vK0dYpT6A',
    status: 'novo',
    tags: ['dentista', 'recife'],
    notes: null,
    custom_fields: {},
    lead_score: 72,
    assigned_to: null,
    created_by: OWNER_ID,
    whatsapp_valid: true,
    whatsapp_validated_at: '2026-09-19T08:12:40.3+00:00',
    unsubscribed_email: false,
    unsubscribed_whatsapp: false,
    unsubscribed_at: null,
    unsubscribed_reason: null,
    consent_given: false,
    consent_at: null,
    created_at: '2026-09-18T15:20:11.9+00:00',
    ...overrides,
  }
}

const groupNotFound = { status: 404, code: 'not_found', when: 'O grupo não existe ou pertence a outra organização.' }
const invalidGroupId = { status: 400, code: 'invalid_request', when: 'O `id` do caminho não é um UUID válido.' }
const duplicateName = {
  status: 409,
  code: 'conflict',
  when: 'Já existe um grupo com esse nome na organização (maiúsculas e minúsculas não diferenciam: "Clientes VIP" e "clientes vip" são o mesmo nome).',
}

export const groupsDoc: ApiResourceDoc = {
  id: 'groups',
  title: 'Grupos de leads',
  description:
    'Grupos de leads são listas manuais que você monta (a tela Grupos do app) e usa como público de campanhas e como gatilho de automações. Um lead pode estar em vários grupos. Não confundir com os grupos do WhatsApp, que são outro recurso. Não há limite de quantidade de grupos nem de membros por plano; o freio é o limite de requisições por minuto.',
  endpoints: [
    {
      id: 'groups-list',
      method: 'GET',
      path: '/groups',
      scope: 'groups:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Lista os grupos de leads da organização, com a contagem de membros',
      description:
        'Devolve os grupos da organização, do mais novo para o mais antigo, cada um com `member_count` (quantidade de leads no grupo). Use `q` para buscar pelo nome. A resposta é paginada por cursor.',
      successStatus: 200,
      params: [
        {
          name: 'q',
          in: 'query',
          type: 'string',
          required: false,
          description: 'Busca por parte do nome, sem diferenciar maiúsculas e minúsculas (de 1 a 100 caracteres).',
        },
        limitParam,
        cursorParam,
      ],
      responseExample: [groupExample, secondGroupExample],
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: '`q` tem mais de 100 caracteres, `limit` está fora de 1 a 200 ou o `cursor` é inválido.',
        },
      ],
    },
    {
      id: 'groups-get',
      method: 'GET',
      path: '/groups/:id',
      scope: 'groups:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Detalhe de um grupo de leads (inclui a contagem de membros)',
      description:
        'Devolve um grupo com nome, descrição, cor, ícone e a quantidade de membros. Para ver os leads do grupo, use `GET /groups/:id/members`. Grupo de outra organização responde 404.',
      successStatus: 200,
      params: [groupIdParam],
      responseExample: groupExample,
      errors: [invalidGroupId, groupNotFound],
    },
    {
      id: 'groups-create',
      method: 'POST',
      path: '/groups',
      scope: 'groups:write',
      rateClass: 'write',
      idempotency: 'optional',
      summary: 'Cria um grupo de leads (nome único por organização)',
      description:
        'Cria um grupo vazio. Só `name` é obrigatório; sem `color` e `icon` valem os padrões do app. O nome precisa ser único na organização, sem diferenciar maiúsculas e minúsculas. Depois use `POST /groups/:id/members` para colocar leads nele.',
      successStatus: 201,
      params: [
        idempotencyParam,
        {
          name: 'name',
          in: 'body',
          type: 'string',
          required: true,
          description: 'Nome do grupo, de 2 a 50 caracteres.',
        },
        descriptionParam,
        colorParam,
        iconParam,
      ],
      requestExample: {
        name: 'Clientes VIP Recife',
        description: 'Clientes com mais de 3 projetos fechados',
        color: '#F59E0B',
        icon: 'Crown',
      },
      responseExample: { ...groupExample, member_count: 0 },
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: 'Nome fora de 2 a 50 caracteres, descrição com mais de 200, cor fora do formato `#RRGGBB`, ícone que não está na lista ou campo desconhecido.',
        },
        duplicateName,
      ],
    },
    {
      id: 'groups-update',
      method: 'PATCH',
      path: '/groups/:id',
      scope: 'groups:write',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Altera nome, descrição, cor ou ícone de um grupo de leads',
      description:
        'Altera só o que for enviado (envie ao menos um campo). Os membros do grupo não mudam. Devolve o grupo já atualizado, com `member_count`.',
      successStatus: 200,
      params: [
        groupIdParam,
        {
          name: 'name',
          in: 'body',
          type: 'string',
          required: false,
          description: 'Novo nome, de 2 a 50 caracteres.',
        },
        descriptionParam,
        colorParam,
        iconParam,
      ],
      requestExample: { name: 'Clientes VIP', color: '#10B981' },
      responseExample: { ...groupExample, name: 'Clientes VIP', color: '#10B981', updated_at: '2026-10-02T10:15:30.2+00:00' },
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: 'Corpo vazio, campo desconhecido, valor fora dos limites (mesmas regras da criação) ou `id` inválido.',
        },
        groupNotFound,
        duplicateName,
      ],
    },
    {
      id: 'groups-delete',
      method: 'DELETE',
      path: '/groups/:id',
      scope: 'groups:write',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Exclui um grupo de leads (os leads não são apagados, só saem do grupo)',
      description:
        'Exclui o grupo e desfaz os vínculos com seus membros; os leads em si continuam existindo. Só funciona se o usuário dono do token for owner ou admin da organização, como na tela. Um grupo que é o público de uma campanha recorrente não pode ser excluído: altere o público da campanha ou exclua a recorrência antes.',
      successStatus: 200,
      params: [groupIdParam],
      responseExample: { id: GROUP_ID, deleted: true, members_unlinked: 14 },
      errors: [
        invalidGroupId,
        {
          status: 403,
          code: 'forbidden',
          when: 'O usuário dono do token não é owner nem admin da organização.',
        },
        groupNotFound,
        {
          status: 409,
          code: 'conflict',
          when: 'O grupo é o público de uma campanha recorrente (`error.details.reason` = `used_by_campaign_schedule`).',
        },
      ],
    },
    {
      id: 'groups-members-list',
      method: 'GET',
      path: '/groups/:id/members',
      scope: 'groups:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: `Leads de um grupo (mais recentemente adicionados primeiro), paginado por cursor${EXPORT_SUMMARY_SUFFIX}`,
      description:
        'Lista os leads do grupo, do que entrou há menos tempo para o mais antigo. Cada item traz `lead_id`, o instante em que entrou no grupo (`added_at`) e o lead completo em `lead`, com os mesmos campos de `GET /leads`.' +
        EXPORT_DESCRIPTION_NOTE,
      successStatus: 200,
      params: [groupIdParam, limitParam, cursorParam],
      responseExample: [
        { lead_id: LEAD_ID, added_at: '2026-10-01T10:00:00.123456+00:00', lead: leadExample({}) },
        {
          lead_id: LEAD_ID_2,
          added_at: '2026-09-30T16:45:12.5+00:00',
          lead: leadExample({
            id: LEAD_ID_2,
            name: 'Rodrigo Cavalcanti',
            email: 'rodrigo@cavalcantiengenharia.com.br',
            phone: null,
            category: null,
            address: null,
            city: null,
            state: null,
            website: null,
            rating: null,
            review_count: null,
            business_status: null,
            source: 'form',
            source_id: 'form_7b1e4c52-9d3a-4f68-8a21-5e0c9d7f3b14_rodrigo@cavalcantiengenharia.com.br',
            status: 'em_contato',
            tags: [],
            custom_fields: { tipo_projeto: 'Comercial' },
            lead_score: 35,
            whatsapp_valid: null,
            whatsapp_validated_at: null,
            consent_given: true,
            consent_at: '2026-09-29T18:07:55.2+00:00',
            created_at: '2026-09-29T18:07:55.31+00:00',
          }),
        },
      ],
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: 'O `id` não é um UUID válido, `limit` está fora de 1 a 200 ou o `cursor` é inválido.',
        },
        EXPORT_PERMISSION_ERROR,
        groupNotFound,
      ],
    },
    {
      id: 'groups-members-add',
      method: 'POST',
      path: '/groups/:id/members',
      scope: 'groups:write',
      rateClass: 'write',
      idempotency: 'optional',
      summary: 'Adiciona leads a um grupo (até 200 por chamada; quem já está no grupo é ignorado)',
      description:
        'Coloca até 200 leads no grupo de uma vez. É tudo ou nada: se algum `lead_ids` não existir na organização (404), ou for uma oportunidade do Radar ainda não aceita (422), nenhum lead é adicionado. Quem já estava no grupo é ignorado (`already_in_group`). Cada lead que entra de fato dispara as automações "quando entrar no grupo"; quem já estava não dispara de novo. IDs repetidos na lista contam uma vez.',
      successStatus: 200,
      params: [
        groupIdParam,
        idempotencyParam,
        {
          name: 'lead_ids',
          in: 'body',
          type: 'uuid[]',
          required: true,
          description: 'IDs dos leads a adicionar, de 1 a 200 por chamada. Todos precisam ser leads da sua organização.',
        },
      ],
      requestExample: { lead_ids: [LEAD_ID, LEAD_ID_2, LEAD_ID_3] },
      responseExample: {
        group_id: GROUP_ID,
        requested: 3,
        added: 2,
        already_in_group: 1,
        added_lead_ids: [LEAD_ID, LEAD_ID_3],
      },
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: '`lead_ids` ausente, vazio, com mais de 200 itens ou com algum valor que não é UUID; campo desconhecido; `id` do grupo inválido.',
        },
        {
          status: 404,
          code: 'not_found',
          when: 'O grupo não existe, ou um ou mais leads não existem na organização. Nesse caso `error.details.lead_ids` lista os IDs que faltam e nenhum lead é adicionado.',
        },
        {
          status: 422,
          code: 'unprocessable',
          when: 'Algum lead é uma oportunidade do Radar ainda não aceita (`error.details.reason` = `radar_opportunity_not_accepted`, com os IDs em `error.details.lead_ids`). Nenhum lead é adicionado.',
        },
      ],
    },
    {
      id: 'groups-members-remove',
      method: 'DELETE',
      path: '/groups/:id/members/:lead_id',
      scope: 'groups:write',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Remove um lead de um grupo (o lead continua existindo)',
      description:
        'Tira o lead do grupo. O lead não é apagado nem alterado, e continua nos outros grupos em que estiver. Para remover vários, chame uma vez por lead.',
      successStatus: 200,
      params: [
        groupIdParam,
        {
          name: 'lead_id',
          in: 'path',
          type: 'uuid',
          required: true,
          description: 'ID do lead a remover do grupo.',
        },
      ],
      responseExample: { id: LEAD_ID, deleted: true, group_id: GROUP_ID },
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: 'O `id` do grupo ou o `lead_id` não é um UUID válido.',
        },
        {
          status: 404,
          code: 'not_found',
          when: 'O grupo não existe na organização, ou o lead não faz parte deste grupo.',
        },
      ],
    },
  ],
}
