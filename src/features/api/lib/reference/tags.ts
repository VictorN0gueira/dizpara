import type { ApiResourceDoc } from '../apiReference.types'

export const tagsDoc: ApiResourceDoc = {
  id: 'tags',
  title: 'Tags',
  description:
    'As tags da organização. Uma tag é um texto guardado nos leads; opcionalmente ela também pode ser cadastrada em Configurações > Tags para aparecer nos seletores mesmo sem nenhum lead. Para colocar ou tirar tags de um lead, use as rotas de tags dentro de Leads.',
  endpoints: [
    {
      id: 'tags-list',
      method: 'GET',
      path: '/tags',
      scope: 'tags:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Lista as tags da organização (registry + tags em uso nos leads) com a contagem de leads',
      description:
        'Devolve todas as tags da organização — as cadastradas em Configurações > Tags somadas às que já estão em uso nos leads — com a quantidade de leads de cada uma, das mais usadas para as menos usadas. ' +
        '`id` e `created_at` vêm `null` para tags que existem só dentro dos leads (sem cadastro); só as cadastradas têm `id`. ' +
        'A lista vem inteira, sem paginação, com no máximo 1000 tags: se houver mais que isso, `meta.truncated` vem `true`.',
      successStatus: 200,
      params: [],
      responseExample: [
        { id: null, name: 'cliente-vip', lead_count: 42, created_at: null },
        { id: '4b9c1e7a-2d58-4f13-8a6c-9e0d3b5f7a21', name: 'Reunião marcada', lead_count: 17, created_at: '2026-09-12T13:20:45.118Z' },
        { id: 'c7d4a0e9-5b21-4c68-b3f7-1a8e6d2c9f04', name: 'Feira 2026', lead_count: 0, created_at: '2026-10-01T08:02:11.904Z' },
      ],
      responseMeta: { truncated: false },
      errors: [],
    },
    {
      id: 'tags-create',
      method: 'POST',
      path: '/tags',
      scope: 'tags:write',
      rateClass: 'write',
      idempotency: 'optional',
      summary: 'Cadastra uma tag na organização (nome de 1 a 50 caracteres, sem duplicar maiúsculas/minúsculas)',
      description:
        'Cadastra uma tag em Configurações > Tags, igual ao botão Criar tag do app, para ela aparecer nos seletores mesmo antes de ser usada em algum lead. ' +
        'O nome tem de 1 a 50 caracteres (espaços nas pontas são removidos) e não pode repetir uma tag que já exista — seja no cadastro, seja só nos leads —, sem diferenciar maiúsculas de minúsculas. ' +
        'Por segurança, a API aceita no máximo 1000 tags por organização.',
      successStatus: 201,
      params: [
        {
          name: 'Idempotency-Key',
          in: 'header',
          type: 'string',
          required: false,
          description: 'Valor único por operação (ex.: um UUID). Repetir a mesma requisição com a mesma chave devolve a resposta original, sem cadastrar de novo.',
        },
        {
          name: 'name',
          in: 'body',
          type: 'string',
          required: true,
          description: 'Nome da tag, de 1 a 50 caracteres.',
        },
      ],
      requestExample: { name: 'Reunião marcada' },
      responseExample: {
        id: '4b9c1e7a-2d58-4f13-8a6c-9e0d3b5f7a21',
        name: 'Reunião marcada',
        lead_count: 0,
        created_at: '2026-10-02T10:15:30.482Z',
      },
      errors: [
        { status: 400, code: 'invalid_request', when: '`name` ausente, vazio, com mais de 50 caracteres ou com algum campo desconhecido no corpo.' },
        { status: 409, code: 'conflict', when: 'Já existe uma tag com esse nome (sem diferenciar maiúsculas de minúsculas), no cadastro ou nos leads.' },
        { status: 422, code: 'unprocessable', when: 'A organização já atingiu o limite de 1000 tags da API.' },
      ],
    },
    {
      id: 'tags-delete',
      method: 'DELETE',
      path: '/tags/:id',
      scope: 'tags:write',
      rateClass: 'write',
      idempotency: 'none',
      summary: 'Remove a tag da organização inteira (leads, automações e smart lists); aceita o UUID do cadastro ou o nome exato',
      description:
        'Remove a tag de toda a organização: tira a tag de todos os leads, apaga o cadastro e limpa as referências a ela. Nas automações, a ação "adicionar tag" perde a tag escolhida e a automação com condição "tem a tag" é **desativada** (para não disparar sem filtro). Nas listas inteligentes, a regra que usava a tag é removida — uma lista que só tinha essa regra fica sem regras e passa a devolver zero leads. Os leads **não** são excluídos. ' +
        'No lugar de `:id` envie o UUID do cadastro (campo `id` de `GET /tags`) ou o **nome exato** da tag, com a mesma grafia usada nos leads e codificado na URL (espaço vira `%20`); a maioria das tags só existe nos leads e não tem `id`. Nomes com `/` ou `\\` não cabem na URL e só podem ser removidos pelo UUID. ' +
        'Cada lead que perde a tag dispara o evento `lead.updated` nos seus webhooks. A resposta repete em `id` o UUID ou o nome que você enviou e traz `leads_updated`, quantos leads perderam a tag.',
      successStatus: 200,
      params: [
        {
          name: 'id',
          in: 'path',
          type: 'string',
          required: true,
          description: 'UUID do cadastro da tag ou o nome exato dela (até 200 caracteres, codificado na URL).',
        },
      ],
      responseExample: {
        id: '4b9c1e7a-2d58-4f13-8a6c-9e0d3b5f7a21',
        deleted: true,
        name: 'Reunião marcada',
        leads_updated: 17,
      },
      errors: [
        { status: 400, code: 'invalid_request', when: 'O nome da tag está vazio, tem mais de 200 caracteres ou contém `/`, `\\` ou caracteres de controle.' },
        { status: 404, code: 'not_found', when: 'O UUID não é de uma tag da sua organização, ou o nome não existe em nenhum lead nem no cadastro.' },
      ],
    },
  ],
}
