// Quebra um texto em pedacos de ate `size` caracteres, com `overlap`
// caracteres de sobreposicao entre pedacos consecutivos. Heuristica simples
// por contagem de caracteres (sem dependencia de tokenizer externo).
export function chunkText(content: string, size = 800, overlap = 100): string[] {
  const trimmed = content.trim()
  if (!trimmed) return []
  if (trimmed.length <= size) return [trimmed]

  const chunks: string[] = []
  const step = size - overlap
  let start = 0
  while (start < trimmed.length) {
    chunks.push(trimmed.slice(start, start + size))
    if (start + size >= trimmed.length) break
    start += step
  }
  return chunks
}
