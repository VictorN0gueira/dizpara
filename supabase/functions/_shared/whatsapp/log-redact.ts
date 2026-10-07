// Redator dos dumps de payload cru dos handlers de coexistência (echo,
// smb_app_state_sync, history -- "INCERTEZA REAL" nos cabeçalhos deles: logam o
// payload inteiro a cada execução até o shape ser confirmado ao vivo).
//
// Regra do spec BSUID: BSUID e username são dado pessoal e NUNCA entram em log
// persistente. Os campos que os carregam viram "[redigido]" em qualquer nível,
// SEMPRE -- inclusive com BSUID_SUPPORT desligado: a Meta já manda BSUID e
// username em todo webhook desde abril/2026, então estes dumps já os gravariam
// hoje (achado da revisão de segurança da Task 30). Só muda o TEXTO do log, nunca o
// comportamento; payload sem esses campos sai idêntico a
// `JSON.stringify(valor ?? null).slice(0, max)`. Telefone, ids e o resto do
// payload seguem como sempre (não é esta mudança que os trata).

const REDACTED_KEYS = new Set([
  'user_id', 'parent_user_id',
  'from_user_id', 'from_parent_user_id',
  'to_user_id', 'to_parent_user_id',
  'recipient_user_id', 'recipient_parent_user_id',
  'username',
])

export function stringifyForLog(value: unknown, maxChars: number): string {
  const text = JSON.stringify(value ?? null, (key, v) => (REDACTED_KEYS.has(key) ? '[redigido]' : v))
  return text.slice(0, maxChars)
}
