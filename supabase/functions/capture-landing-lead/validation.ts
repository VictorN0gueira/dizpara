// Extraído do index.ts para ser testável sem carregar Deno.serve (que roda
// no top-level do index.ts e quebra `deno test` — mesmo padrão usado em
// save-mcp-server/authValidation.ts, whatsapp-webhook/extract.ts etc.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function isValidEmailFormat(email: string): boolean {
  return EMAIL_RE.test(email)
}
