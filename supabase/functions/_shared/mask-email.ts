// Mascara um e-mail para LOG e respostas de diagnostico: e-mail de cliente e dado pessoal e o log do container e persistente.
// Guarda so a 1a letra e o dominio ("j***@dominio.com"); sem arroba, vazio ou so o dominio vira "***".
export function maskEmail(email: string): string {
  const at = email.indexOf('@')
  if (at < 1) return '***'
  return `${email[0]}***${email.slice(at)}`
}
