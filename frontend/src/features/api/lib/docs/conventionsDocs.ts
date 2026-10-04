import type { DocSection } from '../apiDocs.types'

const SUCCESS_EXAMPLE = `{
  "data": { "id": "3f2a1c9e-7b64-4d0a-9a3e-0c5d1e8b2f47", "name": "Clínica Sorriso Pleno" },
  "error": null,
  "meta": { "request_id": "req_8f3a1c2d4e5b6a7c8d9e0f1a" }
}`

const ERROR_EXAMPLE = `{
  "data": null,
  "error": {
    "code": "not_found",
    "message": "Lead não encontrado."
  },
  "meta": { "request_id": "req_8f3a1c2d4e5b6a7c8d9e0f1a" }
}`

const PAGE_EXAMPLE = `{
  "data": [
    { "id": "3f2a1c9e-7b64-4d0a-9a3e-0c5d1e8b2f47", "name": "Clínica Sorriso Pleno" }
  ],
  "error": null,
  "meta": {
    "request_id": "req_8f3a1c2d4e5b6a7c8d9e0f1a",
    "has_more": true,
    "next_cursor": "eyJjIjoiMjAyNi0xMC0wMlQxNDowMzoxMS40ODJaIiwiaSI6IjNmMmEx..."
  }
}`

export const RESPONSE_SECTION: DocSection = {
  id: 'formato-de-resposta',
  title: 'Formato de resposta',
  summary: 'Envelope {data, error, meta}, request_id e erros',
  keywords: ['envelope', 'json', 'request_id', 'meta', 'data', 'error', 'erro'],
  blocks: [
    {
      type: 'p',
      text: 'Toda resposta, de sucesso ou de erro, tem o mesmo envelope com três campos. Assim fica fácil tratar a resposta no Postman, N8N ou Make sem olhar a rota.',
    },
    {
      type: 'table',
      headers: ['Campo', 'Conteúdo'],
      rows: [
        ['`data`', 'O resultado. Objeto, lista ou `null` em caso de erro.'],
        ['`error`', '`null` em sucesso. Em erro: `code` (estável, para o seu código tratar), `message` (em português, para humanos) e, às vezes, `details`.'],
        ['`meta`', 'Sempre traz `request_id`. Listas também trazem `has_more` e `next_cursor`.'],
      ],
    },
    { type: 'code', language: 'json', title: 'Sucesso', code: SUCCESS_EXAMPLE },
    { type: 'code', language: 'json', title: 'Erro', code: ERROR_EXAMPLE },
    {
      type: 'list',
      items: [
        'O status HTTP sempre reflete o resultado (200, 201, 202, 4xx, 5xx). Decida pelo status e use `error.code` para o motivo.',
        '`request_id` também volta no header `X-Request-Id`. Informe-o ao suporte quando precisar de ajuda com uma chamada.',
        'DELETE responde 200 com corpo `{ "id": "...", "deleted": true }` (ferramentas no-code lidam melhor com corpo).',
        'Datas são texto ISO 8601, sempre em UTC (por exemplo `2026-10-02T14:03:11.482+00:00`). Filtros de data (`created_after`/`created_before`) têm precisão de milissegundos.',
        'Campos desconhecidos no corpo dão 400. Na query string, só `GET /leads` recusa parâmetro desconhecido; nas outras listas ele é ignorado, então confira a grafia dos filtros.',
        'Limites de caracteres contam unidades UTF-16 (como em JavaScript): um emoji vale 2. Texto com surrogate solitário, JSON com mais de 32 níveis de aninhamento e datas inexistentes no calendário dão 400.',
        'Use sempre `https://`: o token vai no header `Authorization`, e uma chamada em `http://` já o teria exposto antes do redirecionamento.',
        'Pedidos que a borda (Cloudflare) recusa antes de chegar à API, como um caminho com `%00`, e `GET /v1` sem a barra final voltam fora do envelope.',
      ],
    },
  ],
}

export const PAGINATION_SECTION: DocSection = {
  id: 'paginacao',
  title: 'Paginação',
  summary: 'Cursor com limit e cursor, has_more e next_cursor',
  keywords: ['cursor', 'limit', 'next_cursor', 'has_more', 'pagina', 'lista'],
  blocks: [
    {
      type: 'p',
      text: 'Rotas que listam dados usam paginação por **cursor**, estável mesmo que novos itens entrem enquanto você percorre a lista.',
    },
    {
      type: 'table',
      headers: ['Parâmetro', 'Descrição'],
      rows: [
        ['`limit`', 'Itens por página, de 1 a 200. Padrão: 50.'],
        ['`cursor`', 'Valor de `meta.next_cursor` da página anterior. Omita na primeira página.'],
      ],
    },
    { type: 'code', language: 'json', title: 'Resposta de uma lista', code: PAGE_EXAMPLE },
    {
      type: 'steps',
      items: [
        'Chame a rota sem `cursor` (por exemplo `GET /leads?limit=100`).',
        'Se `meta.has_more` for `true`, chame de novo enviando `cursor=<meta.next_cursor>`, com os mesmos filtros.',
        'Repita até `meta.has_more` ser `false`.',
      ],
    },
    {
      type: 'callout',
      tone: 'info',
      text: 'O cursor é opaco: guarde e devolva exatamente como veio, sem tentar montar ou interpretar. Um cursor inválido responde 400 `invalid_request`.',
    },
    {
      type: 'callout',
      tone: 'tip',
      text: 'No N8N, em **HTTP Request → Options → Pagination**, use "Update a Parameter in Each Request" (tipo Query, nome `cursor`, valor `{{ $response.body.meta.next_cursor }}`) e encerre quando `{{ $response.body.meta.has_more }}` for falso.',
    },
  ],
}

export const IDEMPOTENCY_SECTION: DocSection = {
  id: 'idempotencia',
  title: 'Idempotência',
  summary: 'Idempotency-Key evita ação em dobro em retentativas',
  keywords: ['idempotency', 'idempotency-key', 'repetir', 'retry', 'duplicado', 'replay'],
  blocks: [
    {
      type: 'p',
      text: 'Se uma requisição der timeout, você não sabe se ela chegou. Reenviar poderia criar um lead em dobro ou debitar a cota duas vezes. O header `Idempotency-Key` resolve: mande um valor único por operação e o DizPara executa a ação uma vez só.',
    },
    {
      type: 'table',
      headers: ['Regra', 'Detalhe'],
      rows: [
        ['Formato da chave', '1 a 255 caracteres entre letras, números, `_`, `-`, `:` e `.` (um UUID serve).'],
        ['Rotas com `required`', 'Sem o header, a resposta é 400 `idempotency_key_required`. A referência marca essas rotas.'],
        ['Rotas com `optional`', 'O header é honrado se você enviar.'],
        ['Repetição igual', 'Mesma chave e mesma requisição (rota e corpo): devolve a resposta original com o header `Idempotent-Replay: true`, sem executar de novo.'],
        ['Chave reaproveitada', 'Mesma chave com rota ou corpo diferentes: 422 `idempotency_key_reused`. Gere uma chave nova.'],
        ['Em andamento', 'Se a primeira ainda está processando: 409 `idempotency_in_progress`. Aguarde e tente de novo.'],
        ['Validade', 'A resposta fica guardada por 24 horas, por organização. Só respostas de sucesso (2xx) são guardadas: um erro pode ser retentado com a mesma chave.'],
      ],
    },
    {
      type: 'code',
      language: 'bash',
      title: 'Exemplo',
      code: `curl -X POST 'https://api.dizpara.com/v1/campaigns/ID/dispatch' \\
  -H 'Authorization: Bearer dzp_live_SEU_TOKEN' \\
  -H 'Idempotency-Key: 5b1e0d0e-6a63-4c1a-8a36-5e5d9a1b0c2f'`,
    },
  ],
}

export const ERRORS_SECTION: DocSection = {
  id: 'codigos-de-erro',
  title: 'Códigos de erro',
  summary: 'Todos os error.code e o que cada um significa',
  keywords: ['erro', 'error', 'status', '400', '401', '402', '403', '404', '409', '422', '429', '500'],
  blocks: [
    {
      type: 'p',
      text: 'O campo `error.code` é estável: use-o no seu código. O `error.message` é para leitura humana e pode mudar.',
    },
    {
      type: 'table',
      headers: ['Status', 'Código', 'Significado'],
      rows: [
        ['400', '`invalid_request`', 'Parâmetro, corpo ou cursor inválido. A mensagem diz qual campo.'],
        ['400', '`idempotency_key_required`', 'A rota exige o header `Idempotency-Key`.'],
        ['401', '`unauthorized`', 'Header `Authorization` ausente ou fora do formato `Bearer <token>`; ou token inexistente, expirado ou revogado (esses três têm a mesma mensagem, de propósito). A resposta traz `WWW-Authenticate: Bearer realm="dizpara-api"`.'],
        ['402', '`quota_exceeded`', 'A cota do plano acabou (captura, campanhas ou base de leads). Veja **Limites de uso e cotas**.'],
        ['402', '`plan_limit_reached`', 'Limite de quantidade do plano (por exemplo, formulários). Faça upgrade ou remova um item.'],
        ['403', '`forbidden`', 'O dono do token não tem permissão para esta ação.'],
        ['403', '`insufficient_scope`', 'O token não tem o escopo exigido. `error.details.required_scope` informa qual.'],
        ['403', '`subscription_inactive`', 'Assinatura sem pagamento ativo.'],
        ['404', '`not_found`', 'Recurso ou rota não encontrada (também quando o recurso é de outra organização).'],
        ['405', '`method_not_allowed`', 'Método HTTP não aceito nesta rota. O header `Allow` lista os aceitos.'],
        ['409', '`conflict`', 'O estado atual do recurso não permite a ação (por exemplo, nome já em uso ou campanha em um estado incompatível).'],
        ['409', '`duplicate_lead`', 'Já existe lead com o mesmo telefone ou site na organização.'],
        ['409', '`idempotency_in_progress`', 'Outra requisição com a mesma chave ainda está em andamento.'],
        ['413', '`payload_too_large`', 'Corpo maior que 1 MB.'],
        ['414', '`invalid_request`', 'URL (caminho + query) com mais de 4096 caracteres.'],
        ['422', '`unprocessable`', 'O corpo está bem formado, mas a regra de negócio recusa (por exemplo, valor fora do permitido).'],
        ['422', '`idempotency_key_reused`', 'A `Idempotency-Key` já foi usada em outra requisição.'],
        ['429', '`rate_limited`', 'Muitas requisições por minuto. Respeite o header `Retry-After`.'],
        ['503', '`upstream_error`', 'Um serviço interno falhou ao processar. Tente de novo.'],
        ['500/503', '`internal_error`', 'Erro inesperado. Tente de novo e, se persistir, informe o `request_id` ao suporte.'],
      ],
    },
    {
      type: 'callout',
      tone: 'tip',
      text: 'Reenvie automaticamente só erros 429 e 5xx (com espera crescente). Erros 4xx, exceto 429, não se resolvem repetindo a mesma requisição.',
    },
  ],
}
