import type { ApiParamDoc, ApiResourceDoc } from '../apiReference.types'

// Referência das rotas de conexões de WhatsApp (somente leitura). A VERDADE é
// supabase/functions/_shared/api/routes/whatsapp.ts: a lista de colunas
// (INSTANCE_COLUMNS) é uma whitelist, então só o que está documentado aqui sai.

const EVOLUTION_INSTANCE_ID = 'c3a9e1d4-52b7-4f08-9d6e-1a7b8c4e2f90'
const META_INSTANCE_ID = '5d8e2b71-0c3a-4e96-b1f4-7a2c9d6e8f13'

const instanceExamples = [
  {
    id: EVOLUTION_INSTANCE_ID,
    name: 'Comercial Recife',
    provider: 'evolution',
    status: 'connected',
    phone_number: '5581999990001',
    display_phone_number: null,
    connected_at: '2026-09-18T12:40:05.221+00:00',
    created_at: '2026-09-18T12:31:44.902+00:00',
    risk_profile: 'equilibrado',
    throttle_reason: null,
    throttle_until: null,
    groups_synced_at: '2026-10-01T09:12:30.114+00:00',
    quality_rating: null,
    messaging_limit_tier: null,
    is_on_biz_app: null,
    billing_status: 'unknown',
    billing_checked_at: null,
  },
  {
    id: META_INSTANCE_ID,
    name: 'Clínica Sorriso (oficial)',
    provider: 'meta_official',
    status: 'connected',
    phone_number: null,
    display_phone_number: '+55 81 99999-0002',
    connected_at: '2026-09-25T15:02:47.530+00:00',
    created_at: '2026-09-25T14:58:10.118+00:00',
    risk_profile: 'equilibrado',
    throttle_reason: null,
    throttle_until: null,
    groups_synced_at: null,
    quality_rating: 'GREEN',
    messaging_limit_tier: 'TIER_1K',
    is_on_biz_app: false,
    billing_status: 'ok',
    billing_checked_at: '2026-10-02T08:15:00.000+00:00',
  },
]

const FIELDS_DESCRIPTION =
  '`id`, `name`, `provider`, `status`, `phone_number`, `display_phone_number`, `connected_at`, `created_at`, `risk_profile`, `throttle_reason`, `throttle_until`, `groups_synced_at`, `quality_rating`, `messaging_limit_tier`, `is_on_biz_app`, `billing_status` e `billing_checked_at`'

const idParam: ApiParamDoc = {
  name: 'id',
  in: 'path',
  type: 'uuid',
  required: true,
  description: 'ID da conexão (o campo `id` devolvido por `GET /whatsapp/instances`).',
}

export const whatsappInstancesDoc: ApiResourceDoc = {
  id: 'whatsapp-instances',
  title: 'Conexões WhatsApp',
  description:
    'Consulte as conexões de WhatsApp da organização, tanto as de WhatsApp Web (`evolution`) quanto as da API Oficial da Meta (`meta_official`). Somente leitura: criar, conectar e apagar conexões é feito no app. Credenciais nunca são expostas pela API (chaves, tokens, QR code, PIN, segredo de webhook e IDs internos da conta Meta ficam de fora). Use o `id` da conexão para filtrar templates ou para conferir se ela está pronta antes de disparar uma campanha.',
  endpoints: [
    {
      id: 'whatsapp-instances-list',
      method: 'GET',
      path: '/whatsapp/instances',
      scope: 'whatsapp:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Lista as conexões de WhatsApp da organização (filtros: provider, status), sem credenciais',
      description: `Lista as conexões da organização, da mais antiga para a mais nova, em uma única resposta: não há cursor e \`meta.has_more\` é sempre \`false\` (o plano limita a poucas conexões; o teto de segurança é 100). Campos devolvidos: ${FIELDS_DESCRIPTION}. O significado de cada campo está em \`GET /whatsapp/instances/:id\`.`,
      successStatus: 200,
      params: [
        {
          name: 'provider',
          in: 'query',
          type: 'string',
          required: false,
          description: 'Filtra pelo tipo de conexão: `evolution` (WhatsApp Web) ou `meta_official` (API Oficial da Meta).',
        },
        {
          name: 'status',
          in: 'query',
          type: 'string',
          required: false,
          description: 'Filtra pela situação: `disconnected`, `qr_pending`, `connected` ou `error`.',
        },
      ],
      responseExample: instanceExamples,
      responseMeta: { has_more: false, next_cursor: null },
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: '`provider` ou `status` com um valor que não existe.',
        },
      ],
    },
    {
      id: 'whatsapp-instances-get',
      method: 'GET',
      path: '/whatsapp/instances/:id',
      scope: 'whatsapp:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Detalhe de uma conexão de WhatsApp (status, qualidade, limites), sem credenciais',
      description:
        'Devolve uma conexão com os mesmos campos da lista. `name` é o apelido dado no app (sem apelido, vale o nome da instância nas conexões `evolution` e `null` nas `meta_official`); `status` é `disconnected`, `qr_pending` (aguardando a leitura do QR code), `connected` ou `error`; `risk_profile` é o perfil anti-ban do número (`conservador`, `equilibrado`, `agressivo` ou `livre`), e `throttle_reason`/`throttle_until` informam se o ritmo de envio foi reduzido automaticamente pela saúde do número (`null` quando não há freio). Só nas conexões `meta_official` vêm preenchidos `display_phone_number`, `quality_rating` (`GREEN`, `YELLOW`, `RED` ou `UNKNOWN`), `messaging_limit_tier` (limite diário da Meta, como `TIER_250`, `TIER_1K` ou `TIER_UNLIMITED`) e `is_on_biz_app` (`true` se o número também está no app WhatsApp Business, `null` se ainda não foi determinado); `billing_status` (`unknown`, `ok`, `missing`, `limited` ou `blocked`) vem da Meta e não é em tempo real, pode ficar horas desatualizado, e `billing_checked_at` diz quando foi conferido.',
      successStatus: 200,
      params: [idParam],
      responseExample: instanceExamples[1],
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: 'O `id` da conexão não é um UUID válido.',
        },
        {
          status: 404,
          code: 'not_found',
          when: 'A conexão não existe ou pertence a outra organização.',
        },
      ],
    },
  ],
}
