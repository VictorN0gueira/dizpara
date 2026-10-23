import type { ApiResourceDoc } from '../apiReference.types'

// Referência de métricas agregadas (somente leitura). A VERDADE é
// supabase/functions/_shared/api/routes/analytics.ts: os mesmos 4 widgets do
// Dashboard, calculados por RPCs `api_*` parametrizadas por organização
// (migration 629). Nenhum dado de lead individual sai por aqui: só contagens.

const analyticsSummaryExample = {
  campaigns: {
    sent_total: 1840,
    failed_total: 37,
    concluded: 6,
  },
  leads_by_day: [
    { date: '2026-09-24', leads: 0 },
    { date: '2026-09-25', leads: 12 },
    // ... um item por dia, até hoje (30 no total)
    { date: '2026-10-23', leads: 8 },
  ],
  leads_by_state: [
    { state: 'SP', count: 214 },
    { state: 'RJ', count: 61 },
    { state: 'MG', count: 33 },
  ],
  lead_score: {
    hot: 42,
    warm: 118,
    cold: 305,
    total: 465,
    avg: 52,
  },
}

export const analyticsDoc: ApiResourceDoc = {
  id: 'analytics',
  title: 'Analytics',
  description:
    'Métricas agregadas da organização, as mesmas que o Dashboard mostra: estatísticas de campanhas, leads criados por dia (últimos 30 dias), leads por estado (últimos 30 dias) e distribuição de score da base. Somente leitura, e só devolve contagens e médias: nenhum lead individual sai por aqui. Use para montar relatórios ou painéis externos sem exportar a base.',
  endpoints: [
    {
      id: 'analytics-summary',
      method: 'GET',
      path: '/analytics/summary',
      scope: 'analytics:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Métricas agregadas de campanhas, leads por dia/estado e distribuição de score (mesmos dados do Dashboard)',
      description:
        'Devolve um único objeto com 4 blocos. `campaigns` soma TODAS as campanhas da organização (não só os últimos 30 dias): `sent_total` e `failed_total` são os totais de envios e falhas, e `concluded` conta as campanhas concluídas. `leads_by_day` tem exatamente 30 itens, do mais antigo para o mais recente, um por dia do calendário de Brasília (`AAAA-MM-DD`, com o dia de hoje por último); dias sem nenhum lead aparecem com `leads: 0`, então o array nunca tem buracos. `leads_by_state` lista os 10 estados com mais leads criados nos últimos 30 dias, do maior para o menor (leads sem estado não entram). `lead_score` traz a distribuição da base: `hot` são os leads com score de 71 para cima, `warm` de 41 a 70 e `cold` abaixo de 41; `total` é o número de leads com score calculado e `avg` é a média arredondada para inteiro (0 quando não há leads com score). Os números são calculados a cada chamada, sem cache.',
      successStatus: 200,
      params: [],
      responseExample: analyticsSummaryExample,
      errors: [
        {
          status: 503,
          code: 'upstream_error',
          when: 'Falha temporária ao calcular as métricas. Nada é devolvido parcialmente: repita a chamada.',
        },
      ],
    },
  ],
}
