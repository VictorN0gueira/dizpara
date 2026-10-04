import type { ApiResourceDoc } from '../apiReference.types'

export const accountDoc: ApiResourceDoc = {
  id: 'account',
  title: 'Conta e limites',
  description:
    'A primeira chamada de toda integração: confirma que o token funciona e mostra a organização, o plano, as cotas que ainda restam e os limites de requisições por minuto.',
  endpoints: [
    {
      id: 'me-get',
      method: 'GET',
      path: '/me',
      scope: null,
      rateClass: 'read',
      idempotency: 'none',
      summary: 'Dados do token, da organização, cotas restantes e limites de uso',
      description:
        'Se esta rota responder 200, a autenticação está certa — não precisa informar o ID da organização, o token já pertence a uma. ' +
        'Em `organization` vêm o `id`, o `name` e o `plan` (nome interno: `basico`, `inicial` — exibido como Starter no app —, `pro` ou `business`); ' +
        '`user` é o dono do token e `token.scopes` são os escopos que ele tem **agora**, já cruzados com as permissões atuais do dono, e `token.can_export_leads` diz se ele pode exportar leads (sem isso as listagens em massa respondem 403). ' +
        'Em `quotas`, `lead_captures` e `whatsapp_campaigns` trazem `used`, `limit`, `extra` (pacotes avulsos comprados) e `remaining` (limite menos usado, nunca abaixo de zero, mais os extras), com `cycle_started_at` marcando o início do ciclo mensal atual (pode vir `null`); ' +
        '`leads_storage` mostra quantos leads estão guardados (`stored`) contra o teto do plano (`cap`; `null` significa sem teto, e então `remaining` também é `null`). ' +
        '`rate_limits_per_minute` informa quantas requisições por minuto o seu plano permite por token em cada classe (`read`, `write`, `send`) e o teto somado de toda a organização (`organization`) — use para se auto-regular e evitar o erro 429.',
      successStatus: 200,
      params: [],
      responseExample: {
        organization: {
          id: '1ebf2337-4e4e-4180-839b-3da2a7218f77',
          name: 'Clínica Sorriso Recife',
          plan: 'pro',
        },
        user: {
          id: '9a4c2d10-6b1e-4f3a-8c57-2d9e0b7f1a44',
          name: 'Mariana Albuquerque',
          role: 'owner',
        },
        token: {
          id: '3f6b8e52-7c1d-4a90-b2e8-5d4c9a1f0e37',
          scopes: ['campaigns:read', 'leads:read', 'leads:write', 'pipeline:read', 'tags:read', 'webhooks:manage'],
          can_export_leads: true,
        },
        quotas: {
          lead_captures: {
            used: 320,
            limit: 1000,
            extra: 200,
            remaining: 880,
            cycle_started_at: '2026-09-18T00:00:00.000Z',
          },
          leads_storage: {
            stored: 4120,
            cap: 10000,
            remaining: 5880,
          },
          whatsapp_campaigns: {
            used: 6,
            limit: 10,
            extra: 0,
            remaining: 4,
            cycle_started_at: '2026-09-18T00:00:00.000Z',
          },
        },
        rate_limits_per_minute: {
          read: 300,
          write: 120,
          send: 30,
          organization: 600,
        },
      },
      errors: [],
    },
  ],
}
