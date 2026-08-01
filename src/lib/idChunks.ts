// Achado 16.2/13.7 (Ultimate Code Review): `.in('id', ids)` com milhares de
// UUIDs vira uma query string de centenas de KB — o PostgREST/Kong responde
// 414 (URI Too Long) bem antes disso, e "selecionar todos os N que batem
// com o filtro" (Leads.tsx) alimenta exatamente esse cenário. Toda ação em
// massa sobre uma lista de ids arbitrariamente grande deve passar por aqui.

const ID_CHUNK_SIZE = 300

export async function runInIdChunks(
  ids: string[],
  // PromiseLike (não Promise) porque os query builders do supabase-js são
  // "thenable" mas não implementam catch/finally — funcionam com await
  // normalmente, só não satisfazem o tipo Promise estrutural do TS.
  run: (chunk: string[]) => PromiseLike<{ error: { message: string } | null }>,
): Promise<void> {
  for (let i = 0; i < ids.length; i += ID_CHUNK_SIZE) {
    const { error } = await run(ids.slice(i, i + ID_CHUNK_SIZE))
    if (error) throw new Error(error.message)
  }
}

export async function fetchInIdChunks<T>(
  ids: string[],
  run: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += ID_CHUNK_SIZE) {
    const { data, error } = await run(ids.slice(i, i + ID_CHUNK_SIZE))
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
  }
  return out
}
