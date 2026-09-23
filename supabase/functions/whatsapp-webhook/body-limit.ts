// Extraído de index.ts pra ficar testável isoladamente (index.ts chama
// Deno.serve no escopo de módulo, então importá-lo direto num teste
// abriria um listener HTTP de verdade -- ver comentário completo da
// motivação em index.ts, próximo ao ponto de uso).

// Corpo acima disso é rejeitado ANTES de qualquer processamento -- defesa
// contra amplificação de custo/DoS num endpoint público sem autenticação
// prévia (Fase 5 da mega-auditoria, ver index.ts). Esta é a 4ª vez que esta
// MESMA classe de bug é corrigida neste projeto: um guard baseado só no
// header Content-Length é contornável via Transfer-Encoding: chunked (o
// header é simplesmente omitido, e o corpo real segue sendo lido por
// inteiro depois, sem limite de verdade) -- já corrigido em
// collect-leads/index.ts, submit-capture-form/index.ts e
// meta-whatsapp-webhook/index.ts (este último, inclusive, tinha copiado o
// padrão quebrado originalmente DESTE arquivo antes de ser corrigido). Por
// isso o corpo é lido em stream contando bytes reais (readBodyLimited
// abaixo), nunca confiando no header declarado pelo cliente.
export const MAX_BODY_BYTES = 256_000

// Lê o corpo em stream, contando bytes reais, e aborta assim que ultrapassa
// maxBytes -- nunca confia no header Content-Length (ver comentário de
// MAX_BODY_BYTES acima). Mesmo padrão já usado em meta-whatsapp-webhook/index.ts,
// collect-leads/index.ts e submit-capture-form/index.ts.
export async function readBodyLimited(req: Request, maxBytes: number): Promise<string> {
  const reader = req.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error('PAYLOAD_TOO_LARGE')
      }
      chunks.push(value)
    }
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(merged)
}
