import type { DocSection } from '../apiDocs.types'
import { API_BASE_URL, TOKEN_PLACEHOLDER } from '../apiConstants'

const ME_URL = `${API_BASE_URL}/me`

const ME_CURL = `curl '${ME_URL}' \\
  -H 'Authorization: Bearer ${TOKEN_PLACEHOLDER}'`

export const OVERVIEW_SECTION: DocSection = {
  id: 'visao-geral',
  title: 'Visão geral',
  summary: 'O que a API faz, URL base e primeiros passos',
  keywords: ['introducao', 'comecar', 'base url', 'rest', 'json'],
  blocks: [
    {
      type: 'p',
      text: 'A API REST do DizPara conecta o seu sistema (ou ferramentas como Postman, N8N, Make e Zapier) aos dados da sua organização: leads, campanhas, formulários, pipeline, grupos, tags e conexões de WhatsApp. Toda a comunicação é JSON sobre HTTPS.',
    },
    {
      type: 'table',
      headers: ['Item', 'Valor'],
      rows: [
        ['URL base', `\`${API_BASE_URL}\``],
        ['Autenticação', 'Token Bearer no header `Authorization`'],
        ['Formato', 'JSON (`Content-Type: application/json`)'],
        ['Versão', '`v1`, no caminho da URL'],
      ],
    },
    {
      type: 'callout',
      tone: 'tip',
      text: '**Mesma cota da tela.** Toda ação feita pela API consome a mesma cota do plano que a tela equivalente: buscar leads debita a captura mensal, disparar uma campanha de WhatsApp debita as campanhas do ciclo e criar um lead conta na base de leads. Não existe franquia separada para a API. Detalhes em **Limites de uso e cotas**.',
    },
    { type: 'h3', text: 'Primeiros passos' },
    {
      type: 'steps',
      items: [
        'Crie um token na aba **Tokens**, marcando só os escopos de que a integração precisa.',
        'Copie o token na hora: ele é mostrado uma única vez.',
        'Teste a conexão com `GET /me`. Se voltar 200, a autenticação está certa.',
        'Escolha o endpoint na barra lateral e copie o exemplo pronto (cURL, Postman ou N8N).',
      ],
    },
    {
      type: 'callout',
      tone: 'info',
      text: 'O token pertence a quem o criou. Toda ação da API é registrada no histórico de atividades em nome desse usuário, e o token só faz o que esse usuário pode fazer hoje: se ele perder uma permissão, o token perde o escopo correspondente na hora.',
    },
  ],
}

export const AUTH_SECTION: DocSection = {
  id: 'autenticacao',
  title: 'Autenticação',
  summary: 'Como enviar o token em cURL, Postman, N8N e Make',
  keywords: ['bearer', 'token', 'authorization', 'header', 'postman', 'n8n', 'make', 'credencial', 'organizacao'],
  blocks: [
    {
      type: 'steps',
      items: [
        'Crie um token na aba **Tokens** e copie-o (formato `dzp_live_` seguido de 64 caracteres).',
        'Envie o token em todas as requisições, no header `Authorization: Bearer <token>`.',
        'Confirme com `GET /me`: a resposta traz o ID da organização, os escopos do token e as cotas restantes.',
      ],
    },
    { type: 'code', language: 'bash', title: 'Testar a autenticação', code: ME_CURL },
    {
      type: 'tabs',
      tabs: [
        {
          label: 'Postman',
          blocks: [
            {
              type: 'steps',
              items: [
                `Crie uma requisição \`GET\` para \`${ME_URL}\`.`,
                'Abra a aba **Authorization** e, em **Auth Type**, escolha **Bearer Token**.',
                'Cole o token no campo **Token** (sem escrever a palavra Bearer).',
                'Clique em **Send**. Para reaproveitar, salve o token como variável de coleção.',
              ],
            },
          ],
        },
        {
          label: 'N8N',
          blocks: [
            {
              type: 'steps',
              items: [
                'Adicione um nó **HTTP Request**.',
                'Em **Authentication**, escolha **Generic Credential Type** e, em **Generic Auth Type**, **Header Auth**.',
                'Crie a credencial com **Name** = `Authorization` e **Value** = `Bearer ` seguido do token (a palavra Bearer, um espaço e o token).',
                `Preencha a **URL** com \`${ME_URL}\`, método **GET**, e execute o nó.`,
              ],
            },
          ],
        },
        {
          label: 'Make',
          blocks: [
            {
              type: 'steps',
              items: [
                'Adicione o módulo **HTTP → Make a request**.',
                `Em **URL**, \`${ME_URL}\`; em **Method**, GET.`,
                'Em **Headers**, adicione **Name** = `Authorization` e **Value** = `Bearer ` seguido do token.',
                'Para POST, PATCH e PUT, use **Body type** = Raw e **Content type** = JSON (application/json).',
                'Marque **Parse response** para usar os campos da resposta nos próximos módulos.',
              ],
            },
          ],
        },
      ],
    },
    {
      type: 'callout',
      tone: 'info',
      text: '**O ID da organização não faz parte da autenticação.** Ele aparece na tela só como referência (para identificar a conta em integrações e no suporte). O token já carrega a organização: nenhuma rota pede o ID para autenticar.',
    },
    {
      type: 'callout',
      tone: 'warning',
      text: 'O token é mostrado **uma única vez**, na criação. Se você perder, revogue-o e crie outro. Nunca coloque o token em código público, em repositórios ou em URLs.',
    },
    { type: 'h3', text: 'Respostas de autenticação' },
    {
      type: 'table',
      headers: ['Status', 'Código', 'Quando'],
      rows: [
        ['401', '`unauthorized`', 'Token ausente, mal formado, expirado, revogado ou cujo dono perdeu a permissão.'],
        ['403', '`insufficient_scope`', 'O token não tem o escopo exigido pela rota (veja o escopo no topo de cada endpoint).'],
        ['403', '`subscription_inactive`', 'A assinatura da organização não está ativa (mesmo bloqueio da tela).'],
      ],
    },
  ],
}
