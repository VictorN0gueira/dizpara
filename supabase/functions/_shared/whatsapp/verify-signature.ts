// Validação de assinatura HMAC-SHA256 dos webhooks da Meta
// (X-Hub-Signature-256: sha256=<hex>, assinando o corpo CRU do POST com o
// App Secret). Puro Web Crypto (crypto.subtle) -- sem dependência externa.
//
// Comparação em tempo constante: usar === entre hex strings vazaria timing
// (early-exit no primeiro caractere diferente). timingSafeEqual byte a byte
// evita isso -- mesmo princípio já usado em whatsapp-webhook/index.ts pro
// segredo por-instância da Evolution.

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

/** Calcula o HMAC-SHA256 de `body` com `secret`, retorna hex minúsculo. */
export async function computeMetaSignature(body: string, secret: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(body))
  return Array.from(new Uint8Array(sigBuf))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * Confere o header `X-Hub-Signature-256` contra o corpo CRU do request.
 * `body` precisa ser o texto exato recebido (nunca re-serializar um JSON já
 * parseado -- reordenar chaves ou mudar espaçamento invalida a assinatura).
 */
export async function verifyMetaSignature(body: string, signatureHeader: string | null, secret: string): Promise<boolean> {
  // Fail-closed explícito: um secret vazio ainda produz um HMAC "válido"
  // matematicamente (chave vazia é uma chave como outra qualquer pro
  // algoritmo) -- sem este guard, um META_APP_SECRET esquecido/não
  // configurado (Deno.env.get(...) ?? '', padrão já usado nas outras Edge
  // Functions da Meta deste projeto) abriria o endpoint público pra
  // qualquer payload assinado com chave vazia. Mesma classe de incidente já
  // documentada no CLAUDE.md deste projeto (env var esquecida = feature
  // "funciona" com valor errado, sem erro nenhum visível).
  if (!secret) return false
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false
  const receivedHex = signatureHeader.slice('sha256='.length)
  const expectedHex = await computeMetaSignature(body, secret)
  return timingSafeEqual(receivedHex, expectedHex)
}
