// Regras de dedup e de corrida do envio de formulário (submit-capture-form).
//
// QA ao vivo (2026-10-03):
//  - 5 envios paralelos do MESMO e-mail: 1-3 voltavam 502/503 mesmo com o lead criado pela outra
//    requisição. O trigger BEFORE INSERT de leads (Fix 7.8) faz RETURN NULL quando a linha já
//    existe, e o `.insert().select().single()` recebe PGRST116 -- só o 23505 era tratado.
//  - o mesmo e-mail em outra caixa (MAIÚSCULAS) criava um 2º lead: a chave só fazia trim.

/**
 * Chave estável da mesma pessoa no mesmo formulário: e-mail (sem caixa e sem espaços), senão
 * telefone, senão o hash dos campos. A coluna `email` do lead guarda o texto original; só a chave
 * é normalizada.
 */
export function formDedupKey(args: { email: string | null; phone: string | null; fieldsHash: string }): string {
  const email = args.email?.trim().toLowerCase()
  if (email) return email
  if (args.phone) return args.phone
  return args.fieldsHash
}

/**
 * O INSERT do lead perdeu uma corrida de duplo envio? 23505 = índice único leads_org_source_dedup
 * (a outra transação ainda não tinha commitado); PGRST116 = o trigger devolveu NULL porque a outra
 * já commitou (0 linhas no `.single()`). Nos dois casos a releitura por (org, source, source_id)
 * decide: achou => reaproveita o lead; não achou => é erro de verdade (ex.: base no limite do plano).
 */
export function isLeadInsertRace(code: string | null | undefined): boolean {
  return code === '23505' || code === 'PGRST116'
}
