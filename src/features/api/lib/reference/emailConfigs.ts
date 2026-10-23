import type { ApiParamDoc, ApiResourceDoc } from '../apiReference.types'

// Referência das rotas de conexões de e-mail (somente leitura). A VERDADE é
// supabase/functions/_shared/api/routes/email-configs.ts: a lista de colunas
// (EMAIL_CONFIG_COLUMNS) é uma whitelist, então só o que está documentado aqui
// sai -- nenhuma credencial (senha SMTP) atravessa esta API.

const EMAIL_CONFIG_ID = '7f2a9c0e-4b6d-4e81-9c3f-1d5a8b4e6c72'

const emailConfigExample = {
  id: EMAIL_CONFIG_ID,
  name: 'Comercial',
  provider: 'smtp',
  smtp_host: 'smtp.hostinger.com',
  smtp_port: 465,
  smtp_user: 'comercial@clinicasorriso.com.br',
  from_name: 'Clínica Sorriso',
  from_email: 'comercial@clinicasorriso.com.br',
  is_verified: true,
  created_at: '2026-09-18T12:31:44.902+00:00',
}

const FIELDS_DESCRIPTION =
  '`id`, `name`, `provider`, `smtp_host`, `smtp_port`, `smtp_user`, `from_name`, `from_email`, `is_verified` e `created_at`'

const idParam: ApiParamDoc = {
  name: 'id',
  in: 'path',
  type: 'uuid',
  required: true,
  description: 'ID da conexão de e-mail (o campo `id` devolvido por `GET /email-configs`).',
}

export const emailConfigsDoc: ApiResourceDoc = {
  id: 'email-configs',
  title: 'Conexões de e-mail',
  description:
    'Consulte as conexões de e-mail (SMTP) da organização, usadas para disparar campanhas por e-mail. Somente leitura: criar, editar e apagar uma conexão é feito no app, porque exige testar a conexão SMTP ao vivo (sem isso o usuário salvaria uma credencial que nunca funciona). Nenhuma credencial é exposta pela API (a senha SMTP nunca sai, mesmo nas organizações que ainda têm o valor legado em texto puro no banco). Use o `id` da conexão para conferir se ela está verificada antes de disparar uma campanha por e-mail.',
  endpoints: [
    {
      id: 'email-configs-list',
      method: 'GET',
      path: '/email-configs',
      scope: 'email:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Lista as conexões de e-mail (SMTP) da organização, sem credenciais',
      description: `Lista as conexões da organização, da mais antiga para a mais nova, em uma única resposta: não há cursor e \`meta.has_more\` é sempre \`false\` (o plano limita a poucas conexões; o teto de segurança é 100). Campos devolvidos: ${FIELDS_DESCRIPTION}. O significado de cada campo está em \`GET /email-configs/:id\`.`,
      successStatus: 200,
      params: [],
      responseExample: [emailConfigExample],
      responseMeta: { has_more: false, next_cursor: null },
      errors: [],
    },
    {
      id: 'email-configs-get',
      method: 'GET',
      path: '/email-configs/:id',
      scope: 'email:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Detalhe de uma conexão de e-mail (host, porta, remetente), sem credenciais',
      description:
        'Devolve uma conexão com os mesmos campos da lista. `name` é o apelido dado no app; `provider` é `smtp`, `gmail` ou `outlook`; `smtp_host`/`smtp_port`/`smtp_user` são os dados de conexão (sem a senha); `from_name`/`from_email` são o remetente usado nas campanhas; `is_verified` é `true` só depois que o botão Testar do app confirmar a conexão com sucesso -- toda edição da conexão zera `is_verified` até um novo teste.',
      successStatus: 200,
      params: [idParam],
      responseExample: emailConfigExample,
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
