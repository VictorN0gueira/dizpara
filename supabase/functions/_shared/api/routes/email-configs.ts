// Configurações de e-mail (SMTP) pela API pública, SOMENTE LEITURA. Criar/editar
// uma conexão de e-mail exige testar a conexão SMTP ao vivo (sem isso o usuário
// salvaria uma credencial que nunca funciona) e fica só no app -- nenhum segredo
// atravessa esta API.
//
// Toda query filtra por org_id (ctx.sb é service_role e bypassa RLS). Lista
// pequena por desenho (conexões de e-mail: teto de poucas por plano, mesmo
// raciocínio das conexões de WhatsApp em whatsapp.ts) devolve tudo sem cursor.

import { isUuid, list, ok } from '../http.ts'
import { unwrap } from '../db-errors.ts'
import { defineRoute, errors, type ApiContext, type ApiResult, type RouteDef } from '../types.ts'

/** Teto defensivo da lista de conexões (o plano já limita a poucas; isto só protege de lixo). */
const MAX_EMAIL_CONFIGS = 100

// WHITELIST de email_configs. FORA, e por quê:
//   smtp_password      -- coluna legada em texto puro (migration 085: nulificada e
//     migrada pro Vault; hoje sempre NULL na prática, mas nunca deve ser lida mesmo assim)
//   gmail_refresh_token -- outra credencial legada em texto puro, da integração OAuth
//     original (migration 001); nulificada na mesma limpeza da smtp_password (migration 087)
//   smtp_vault_id       -- UUID que referencia vault.secrets (a credencial real); só serve
//     pra get_smtp_password() da própria Edge Function de envio
//   org_id              -- já é a organização do token
const EMAIL_CONFIG_COLUMNS = [
  'id', 'name', 'provider', 'smtp_host', 'smtp_port', 'smtp_user',
  'from_name', 'from_email', 'is_verified', 'created_at',
].join(',')

function requireUuid(value: string, what: string): string {
  if (!isUuid(value)) throw errors.invalid(`${what} inválido.`)
  return value
}

async function listEmailConfigs(ctx: ApiContext): Promise<ApiResult> {
  const rows = unwrap(
    await ctx.sb.from('email_configs').select(EMAIL_CONFIG_COLUMNS).eq('org_id', ctx.orgId)
      .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(MAX_EMAIL_CONFIGS),
  ) as Array<Record<string, unknown>>
  return list(rows, { nextCursor: null })
}

async function getEmailConfig(ctx: ApiContext): Promise<ApiResult> {
  const id = requireUuid(ctx.params.id, 'ID da conexão de e-mail')
  const row = unwrap(
    await ctx.sb.from('email_configs').select(EMAIL_CONFIG_COLUMNS).eq('id', id).eq('org_id', ctx.orgId).maybeSingle(),
  ) as Record<string, unknown> | null
  if (!row) throw errors.notFound('Conexão de e-mail')
  return ok(row)
}

export const emailConfigRoutes: RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/email-configs',
    scope: 'email:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Lista as conexões de e-mail (SMTP) da organização, sem credenciais',
    handler: listEmailConfigs,
  }),

  defineRoute({
    method: 'GET',
    path: '/email-configs/:id',
    scope: 'email:read',
    rateClass: 'read',
    idempotency: 'none',
    summary: 'Detalhe de uma conexão de e-mail (host, porta, remetente), sem credenciais',
    handler: getEmailConfig,
  }),
]
