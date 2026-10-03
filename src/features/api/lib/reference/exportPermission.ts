import type { ApiErrorDoc } from '../apiReference.types'

// Trava das rotas que devolvem leads EM MASSA (migration 579): a API não pode ser
// um caminho mais largo que a tela, onde `can_export_leads = false` impede baixar a
// base. A verdade é o código: `assertCanExportLeads` em
// supabase/functions/_shared/api/types.ts, chamada em GET /leads,
// GET /groups/:id/members, GET /smart-lists/:id/leads e GET /forms/:id/submissions
// (o resumo das 4 termina com o sufixo abaixo -- o teste de paridade confere).

/** Sufixo do `summary` das rotas de listagem em massa (igual ao das rotas do backend). */
export const EXPORT_SUMMARY_SUFFIX = '. Exige que o dono do token possa exportar leads'

/** Frase pro fim da `description` dessas rotas. */
export const EXPORT_DESCRIPTION_NOTE =
  ' Esta listagem em massa exige que o dono do token tenha a permissão **Exportar leads** (a mesma que libera a exportação na tela), conferida a cada requisição: se ela for retirada, o token passa a receber 403 `forbidden` aqui, sem precisar trocar o token. O token também precisa do escopo `leads:read`: quem tem só o escopo da rota (por exemplo `groups:read`, `smartlists:read`, `forms:read` ou `campaigns:read`) recebe 403 `insufficient_scope`. Consultar UM lead pelo ID (`GET /leads/:id`) continua liberado.'

export const EXPORT_PERMISSION_ERROR: ApiErrorDoc = {
  status: 403,
  code: 'forbidden',
  when: 'O dono do token não tem a permissão **Exportar leads** (`error.details.required_permission` = `can_export_leads`). Libere em Configurações → Equipe; owner e admin já têm por padrão, membros não.',
}
