import type { ApiResourceDoc } from '../apiReference.types'

// Referência da busca de leads no Google Maps. A verdade é o código:
// supabase/functions/_shared/api/routes/lead-capture.ts, que chama a mesma Edge
// Function da tela de Busca (collect-leads) -- nenhuma regra de cota é reimplementada.

const CAPTURED_LEAD_IDS = [
  '7c1e2a8e-3b6f-4a35-9f43-5d5f7a1c9c10',
  'b3a9d2f4-1c7e-4e58-8b0a-6d2f9e41a7c3',
  '0d8e4c61-72a5-4b9f-9c3d-1e6a8f205b47',
  'e91b3f07-5a2c-4d68-b4e1-3c7d9a0f6821',
]

export const leadSearchDoc: ApiResourceDoc = {
  id: 'lead-search',
  title: 'Busca de leads (Google Maps)',
  description:
    'A mesma busca da tela Buscar leads, feita pela API e com o mesmo custo: consome a cota mensal de captura do plano (resultados duplicados também contam). O header Idempotency-Key é obrigatório para que uma repetição automática do N8N, do Make ou do Postman não cobre duas vezes.',
  endpoints: [
    {
      id: 'lead-search-run',
      method: 'POST',
      path: '/leads/search',
      scope: 'leads:capture',
      rateClass: 'send',
      idempotency: 'required',
      summary: 'Busca leads no Google Maps e os salva na base (consome a cota mensal de captura, igual à tela de Busca)',
      description:
        'Consulta o Google Maps por `query` em `location`, salva na sua base os resultados que ainda não existem (origem `google_maps`) e dispara, para cada lead novo, a automação "lead criado" e o webhook `lead.created`. A resposta traz só os números e os IDs dos leads novos; leia cada um com GET /leads/:id. Se a cota restante ou o espaço livre na base for menor que `max_results`, a busca tenta apenas o que couber, sem dar erro; para buscas grandes, prefira vários pedidos com `max_results` menor. Se a busca passar de cerca de 48 segundos, ou se a conexão for interrompida depois que a cota já foi reservada (nesse caso o `message` diz que o resultado não pôde ser confirmado), a resposta é 202 com `{ "status": "processing", "query", "location", "max_results", "message" }`: ela continua em segundo plano e você NÃO deve repetir o pedido (repetir gasta cota de novo, porque duplicados contam); confira os leads em GET /leads e a cota em GET /me, pois a cota reservada e não usada volta sozinha em até cerca de 15 minutos. `google_api_degraded: true` avisa que o Google falhou no meio da busca e o resultado pode estar incompleto.',
      successStatus: 200,
      params: [
        {
          name: 'Idempotency-Key',
          in: 'header',
          type: 'string',
          required: true,
          description:
            'Obrigatório. Valor único por busca (1 a 255 caracteres: letras, números, `_`, `-`, `:` e `.`; ex.: um UUID). Repetir a requisição com a mesma chave devolve a resposta original sem buscar nem cobrar cota de novo.',
        },
        {
          name: 'query',
          in: 'body',
          type: 'string',
          required: true,
          description: 'O que buscar, de 2 a 500 caracteres, ex.: `Dentista`. Para vários nichos, separe por vírgula (`Dentista, Academia`; até 10).',
        },
        {
          name: 'location',
          in: 'body',
          type: 'string',
          required: true,
          description:
            'Onde buscar, de 2 a 500 caracteres, ex.: `Recife - PE`. Vários locais separados por vírgula (até 10); cada combinação de nicho e local vira uma consulta ao Google, com teto de 30 consultas por busca.',
        },
        {
          name: 'max_results',
          in: 'body',
          type: 'integer',
          required: false,
          description:
            'Máximo de resultados a analisar, de 1 a 500 (padrão 20). É também o teto de cota que a busca pode gastar. O Google pode devolver menos do que o pedido, principalmente em cidades pequenas ou nichos raros.',
        },
      ],
      requestExample: { query: 'Dentista', location: 'Recife - PE', max_results: 5 },
      responseExample: {
        query: 'Dentista',
        location: 'Recife - PE',
        max_results: 5,
        inserted: 4,
        duplicates: 1,
        lead_ids: CAPTURED_LEAD_IDS,
        quota_consumed: 5,
        quota_remaining: 495,
        google_api_degraded: false,
      },
      errors: [
        {
          status: 400,
          code: 'invalid_request',
          when: 'Corpo inválido: `query` ou `location` ausente ou com menos de 2 caracteres, `max_results` fora de 1 a 500 ou não inteiro, ou campo desconhecido (como `radius` ou `org_id`). Nada é cobrado.',
        },
        {
          status: 400,
          code: 'idempotency_key_required',
          when: 'Faltou o header `Idempotency-Key`. Nada é buscado nem cobrado.',
        },
        {
          status: 402,
          code: 'quota_exceeded',
          when: 'A cota mensal de captura de leads acabou. `error.details.reason` é `monthly_quota_exhausted` e, quando disponíveis, vêm `quota_remaining`, `plan_remaining`, `extras_remaining` e `reset_in_days` (dias até a renovação do ciclo). Compre um pacote extra ou aguarde a renovação.',
        },
        {
          status: 402,
          code: 'plan_limit_reached',
          when: 'A base de leads do plano está cheia (`error.details.reason` é `storage_exhausted`): nada é buscado nem cobrado. Exclua leads ou faça upgrade.',
        },
        {
          status: 502,
          code: 'upstream_error',
          when: 'Não foi possível concluir a busca agora. A cota reservada e não usada é devolvida automaticamente; a chave de idempotência fica livre, então você pode tentar de novo com a mesma `Idempotency-Key`.',
        },
      ],
      quotaNote:
        'Gasta a cota mensal de captura de leads (primeiro a do plano, depois os pacotes extras): 1 captura por resultado analisado, até `max_results`. Resultados duplicados (já existentes na sua base) também contam, pois a consulta ao Google foi feita. A cota reservada que a busca não usa volta sozinha. Cada lead novo ainda ocupa 1 vaga na base de leads do plano. Repetir a mesma `Idempotency-Key` não cobra de novo; GET /me mostra o saldo em `quotas.lead_captures`.',
    },
  ],
}
