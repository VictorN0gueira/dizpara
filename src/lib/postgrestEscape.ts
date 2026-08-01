// Fase 27.1 (Ultimate Code Review, CRÍTICO): 5 cópias independentes desta
// mesma lógica de escape existiam (leadFilters, Notifications, SmartLists,
// TestNodeModal, FlowManualRunModal, TestTriggerModal) — nenhuma delas
// escapava os caracteres que a gramática de filtro do PostgREST usa dentro
// de .or()/.not(). Um termo de busca com vírgula ("Silva, Souza & Cia",
// nome de empresa brasileiro comuníssimo) quebra a árvore de filtros
// inteira com HTTP 400 "failed to parse logic tree" — na lista, na
// contagem e no export ao mesmo tempo, sempre que os 3 compartilham o
// mesmo helper.

/** Escapa `%`, `_` e `\` — sem isso, buscar "50%" ou "nome_da_empresa" vira
 *  coringa de LIKE/ILIKE em vez de texto literal. */
export function escapeLikeTerm(v: string): string {
  return v.replace(/[%_\\]/g, c => '\\' + c)
}

// PostgREST usa `,` para separar condições e `()` para agrupar dentro do
// mini-linguagem de .or()/.not() — a correção documentada pelo próprio
// PostgREST é envolver o valor em aspas duplas, escapando `\` e `"`
// internos. Isso neutraliza `,`, `(`, `)` e qualquer outro caractere
// especial da gramática sem afetar os wildcards % / _ do LIKE (que são
// semântica do Postgres, resolvida DEPOIS do parse do PostgREST).
function quoteForOrGrammar(v: string): string {
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** Termo pronto pra usar como operando dentro de .or()/.not(), já com os
 *  wildcards `%` ao redor: `` `col.ilike.${buildOrIlikeTerm(raw)}` ``. */
export function buildOrIlikeTerm(raw: string): string {
  return quoteForOrGrammar(`%${escapeLikeTerm(raw)}%`)
}
