// Consultas BSUID do export LGPD (export-user-data) -- Task 28 do plano
// docs/superpowers/plans/2026-10-05-bsuid-adaptacao-plan.md; spec §5.8.
//
// O titular (a org) tem direito a TODO dado pessoal que o DizPara guarda sobre os
// contatos dela, e o BSUID/username são dado pessoal (LGPD art. 5º I). Por isso o
// export leva as colunas de contato das mensagens e a tabela de identidades. NÃO
// depende do interruptor BSUID_SUPPORT: portabilidade cobre o que existe, ligado
// ou não.
//
// O export NUNCA regride: se a migration 602 ainda não existe no banco (deploy da
// função antes do schema), as mensagens saem com as colunas de sempre e as
// identidades saem vazias -- mesmo comportamento best-effort das demais seções.

export const MESSAGE_COLUMNS_LEGACY = 'id, lead_id, phone, direction, body, media_url, media_type, status, sent_at, created_at'
export const MESSAGE_COLUMNS = 'id, lead_id, phone, contact_bsuid, contact_parent_bsuid, direction, body, media_url, media_type, status, sent_at, created_at'

export const IDENTITY_COLUMNS = 'lead_id, waba_id, bsuid, parent_bsuid, username, linked_via, first_seen_at, last_seen_at, superseded_at'

export interface ExportQueryError {
  message?: string
  code?: string
}

export interface ExportResult<T> {
  data: T[] | null
  error: ExportQueryError | null
}

export async function fetchMessagesForExport(
  // deno-lint-ignore no-explicit-any
  client: any,
  orgId: string,
  limit: number,
  // deno-lint-ignore no-explicit-any
): Promise<ExportResult<Record<string, any>>> {
  const query = (columns: string) => client
    .from('whatsapp_messages')
    .select(columns)
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
    .limit(limit)

  const first = await query(MESSAGE_COLUMNS)
  if (!first.error) return { data: first.data ?? [], error: null }

  // Colunas novas ausentes (ou qualquer falha): tenta de novo como o export sempre fez.
  console.warn(`[lgpd-export] consulta de mensagens com colunas BSUID falhou code=${first.error.code ?? 'n/a'} -- repetindo com as colunas legadas`)
  const legacy = await query(MESSAGE_COLUMNS_LEGACY)
  if (!legacy.error) return { data: legacy.data ?? [], error: null }
  return { data: null, error: { message: legacy.error.message, code: legacy.error.code } }
}

export async function fetchIdentitiesForExport(
  // deno-lint-ignore no-explicit-any
  client: any,
  orgId: string,
  limit: number,
  // deno-lint-ignore no-explicit-any
): Promise<ExportResult<Record<string, any>>> {
  const { data, error } = await client
    .from('lead_whatsapp_identities')
    .select(IDENTITY_COLUMNS)
    .eq('org_id', orgId)
    .order('first_seen_at', { ascending: false })
    .limit(limit)
  if (error) return { data: [], error: { message: error.message, code: error.code } }
  return { data: data ?? [], error: null }
}
