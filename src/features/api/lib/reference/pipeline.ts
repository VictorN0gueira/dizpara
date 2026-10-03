import type { ApiResourceDoc } from '../apiReference.types'

export const pipelineDoc: ApiResourceDoc = {
  id: 'pipeline',
  title: 'Funil (pipeline)',
  description:
    'As etapas do funil de vendas (as colunas do Kanban) e quantos leads há em cada uma. É somente leitura: criar, renomear ou reordenar etapas é feito no app. Para mover um lead de etapa, use `PUT /leads/:id/stage`.',
  endpoints: [
    {
      id: 'pipeline-stages-list',
      method: 'GET',
      path: '/pipeline/stages',
      scope: 'pipeline:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Etapas do funil da organização (sistema + customizadas), na ordem do Kanban',
      description:
        'Devolve as etapas ativas do funil, na mesma ordem em que aparecem no Kanban. O campo `key` é exatamente o valor aceito e devolvido no campo `status` dos leads. ' +
        '`kind` diz se a etapa é nativa (`system`) ou criada pela sua organização (`custom`), e `category` é o papel dela no funil (`entrada`, `em_andamento`, `ganho` ou `perda`; `null` se não definido). ' +
        'A lista inteira vem de uma vez, sem paginação. Em `meta.system_status_keys` vêm os 5 status nativos (`novo`, `em_contato`, `qualificado`, `descartado`, `vendido`), que existem em toda organização — mas `vendido` só pode ser usado em um lead (pela API ou pela tela) quando a coluna Vendido está ativada no Kanban, e só aparece na lista nesse caso; sem a coluna ativa o lead sumiria do funil, então a API responde 400.',
      successStatus: 200,
      params: [],
      responseExample: [
        { key: 'novo', label: 'Novo', color: '#09C0E0', kind: 'system', category: 'entrada', position: 0 },
        { key: 'em_contato', label: 'Em Contato', color: '#008BFE', kind: 'system', category: 'em_andamento', position: 1 },
        { key: 'custom_ab12cd34', label: 'Orçamento enviado', color: '#F59E0B', kind: 'custom', category: 'em_andamento', position: 2 },
        { key: 'qualificado', label: 'Qualificado', color: '#22c55e', kind: 'system', category: 'ganho', position: 3 },
        { key: 'descartado', label: 'Descartado', color: '#a1a1aa', kind: 'system', category: 'perda', position: 4 },
      ],
      responseMeta: { system_status_keys: ['novo', 'em_contato', 'qualificado', 'descartado', 'vendido'] },
      errors: [],
    },
    {
      id: 'pipeline-summary-get',
      method: 'GET',
      path: '/pipeline/summary',
      scope: 'pipeline:read',
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Quantidade de leads em cada etapa do funil (mesma contagem de GET /leads?status=; não conta leads anonimizados por LGPD)',
      description:
        'Devolve, para cada etapa ativa do funil e na ordem do Kanban, quantos leads estão nela (`lead_count`) — o mesmo número que o topo de cada coluna do Kanban mostra, com uma exceção: aqui os leads anonimizados por LGPD **não** entram (a contagem bate com `GET /leads?status=`), e o Kanban do app ainda pode contá-los, então o número da tela pode ser um pouco maior. ' +
        'Oportunidades do Radar ainda pendentes ou recusadas não contam, porque ainda não são leads de verdade. `meta.total_leads` é a soma de todas as etapas listadas; leads em uma etapa que não aparece na lista (por exemplo `vendido`, com a coluna desativada) ficam de fora dessa soma.',
      successStatus: 200,
      params: [],
      responseExample: [
        { key: 'novo', label: 'Novo', position: 0, lead_count: 128 },
        { key: 'em_contato', label: 'Em Contato', position: 1, lead_count: 54 },
        { key: 'custom_ab12cd34', label: 'Orçamento enviado', position: 2, lead_count: 19 },
        { key: 'qualificado', label: 'Qualificado', position: 3, lead_count: 31 },
        { key: 'descartado', label: 'Descartado', position: 4, lead_count: 12 },
      ],
      responseMeta: { total_leads: 244 },
      errors: [],
    },
  ],
}
