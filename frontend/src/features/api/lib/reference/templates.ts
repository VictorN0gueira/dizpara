import type { ApiParamDoc, ApiResourceDoc } from '../apiReference.types'

// Referência das rotas de templates do WhatsApp Oficial (somente leitura). A
// VERDADE é supabase/functions/_shared/api/routes/whatsapp.ts: TEMPLATE_COLUMNS é
// uma whitelist e `components` passa por stripMetaHandles (remove header_handle).

const META_INSTANCE_ID = '5d8e2b71-0c3a-4e96-b1f4-7a2c9d6e8f13'

const promoTemplate = {
  id: 'b4e7a1c8-2d95-4f03-8a6b-5c1e9d7f3a20',
  instance_id: META_INSTANCE_ID,
  name: 'promo_black_friday',
  language: 'pt_BR',
  category: 'MARKETING',
  status: 'approved',
  rejection_reason: null,
  rejection_recommendation: null,
  components: [
    { type: 'HEADER', format: 'IMAGE' },
    {
      type: 'BODY',
      text: 'Olá {{1}}! A {{2}} está com condições especiais na Black Friday: 30% de desconto até domingo.',
      example: { body_text: [['Maria', 'Clínica Sorriso']] },
    },
    { type: 'FOOTER', text: 'Responda SAIR para não receber mais mensagens' },
    {
      type: 'BUTTONS',
      buttons: [
        { type: 'QUICK_REPLY', text: 'Quero saber mais' },
        { type: 'URL', text: 'Ver ofertas', url: 'https://www.exemplo.com.br/black-friday' },
      ],
    },
  ],
  variable_map: ['nome', 'empresa'],
  parameter_format: 'POSITIONAL',
  source: 'dizpara',
  created_at: '2026-09-26T10:14:22.380+00:00',
  synced_at: '2026-10-01T16:40:05.912+00:00',
  last_edited_at: null,
  appeal_requested_at: null,
}

const pendingTemplate = {
  id: '6c2f8d94-1e07-4b53-9c8a-d3a5e1b7f240',
  instance_id: META_INSTANCE_ID,
  name: 'confirmacao_agendamento',
  language: 'pt_BR',
  category: 'UTILITY',
  status: 'pending',
  rejection_reason: null,
  rejection_recommendation: null,
  components: [
    {
      type: 'BODY',
      text: 'Olá {{1}}, seu horário está confirmado para {{2}}. Responda aqui se precisar remarcar.',
      example: { body_text: [['Maria', '05/10 às 14h']] },
    },
  ],
  variable_map: ['nome', 'data'],
  parameter_format: 'POSITIONAL',
  source: 'dizpara',
  created_at: '2026-10-02T09:03:51.007+00:00',
  synced_at: null,
  last_edited_at: null,
  appeal_requested_at: null,
}

const idParam: ApiParamDoc = {
  name: 'id',
  in: 'path',
  type: 'uuid',
  required: true,
  description: 'ID do template (o campo `id` devolvido por `GET /templates`).',
}

const FIELDS_DESCRIPTION =
  '`id`, `instance_id`, `name`, `language`, `category`, `status`, `rejection_reason`, `rejection_recommendation`, `components`, `variable_map`, `parameter_format`, `source`, `created_at`, `synced_at`, `last_edited_at` e `appeal_requested_at`'

export const templatesDoc: ApiResourceDoc = {
  id: 'templates',
  title: 'Templates do WhatsApp Oficial',
  description:
    'Consulte os templates de mensagem do WhatsApp Oficial (API da Meta) da organização: mensagens pré-aprovadas pela Meta, necessárias para iniciar uma conversa fora da janela de 24 horas. Somente leitura: criar, editar e enviar templates para aprovação é feito no app. O ID do template na Meta e os caminhos internos das mídias não são expostos pela API.',
  endpoints: [
    {
      id: 'templates-list',
      method: 'GET',
      path: '/templates',
      scope: 'templates:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Lista os templates de WhatsApp oficial (filtros: status, category, instance_id)',
      description: `Lista os templates da organização, do mais recente para o mais antigo. Campos devolvidos: ${FIELDS_DESCRIPTION}. Só templates com \`status\` igual a \`approved\` podem ser usados em campanhas; o significado de cada campo está em \`GET /templates/:id\`.`,
      successStatus: 200,
      params: [
        {
          name: 'status',
          in: 'query',
          type: 'string',
          required: false,
          description:
            'Filtra pelo status: `draft` (ainda não enviado à Meta), `pending` (em análise), `approved`, `rejected`, `paused` ou `disabled`.',
        },
        {
          name: 'category',
          in: 'query',
          type: 'string',
          required: false,
          description: 'Filtra pela categoria: `MARKETING`, `UTILITY` ou `AUTHENTICATION`.',
        },
        {
          name: 'instance_id',
          in: 'query',
          type: 'uuid',
          required: false,
          description:
            'Só templates desta conexão (o `id` de `GET /whatsapp/instances`). Uma conexão de outra organização simplesmente não devolve nada.',
        },
        {
          name: 'limit',
          in: 'query',
          type: 'integer',
          required: false,
          description: 'Itens por página, de 1 a 200 (padrão 50).',
        },
        {
          name: 'cursor',
          in: 'query',
          type: 'string',
          required: false,
          description: 'Valor de `meta.next_cursor` da página anterior. Omita na primeira página.',
        },
      ],
      responseExample: [promoTemplate, pendingTemplate],
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: '`status` ou `category` com um valor que não existe, `instance_id` que não é UUID, `limit` fora de 1 a 200 ou `cursor` inválido.',
        },
      ],
    },
    {
      id: 'templates-get',
      method: 'GET',
      path: '/templates/:id',
      scope: 'templates:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Detalhe de um template de WhatsApp oficial, com componentes e variáveis',
      description:
        'Devolve um template com os mesmos campos da lista. `components` traz a estrutura no formato da Meta (`HEADER`, `BODY`, `FOOTER`, `BUTTONS` ou `CAROUSEL`); o identificador de upload de mídia da Meta (`header_handle`) é removido, então um cabeçalho de imagem ou vídeo aparece só com `format`. `variable_map` lista os nomes das variáveis na ordem em que o template as espera (para `parameter_format` `POSITIONAL`, o primeiro nome é o `{{1}}`; para `NAMED`, o nome é o próprio `{{nome}}`). `rejection_reason` e `rejection_recommendation` vêm preenchidos quando a Meta rejeita o template, `source` é `dizpara` (criado no app) ou `imported` (trazido do WhatsApp Manager), e `synced_at`, `last_edited_at` e `appeal_requested_at` são as datas da última sincronização com a Meta, da última edição e do último pedido de revisão.',
      successStatus: 200,
      params: [idParam],
      responseExample: promoTemplate,
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: 'O `id` do template não é um UUID válido.',
        },
        {
          status: 404,
          code: 'not_found',
          when: 'O template não existe ou pertence a outra organização.',
        },
      ],
    },
  ],
}
