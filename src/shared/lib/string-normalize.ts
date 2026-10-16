// Extraído de LeadSearchModal.tsx (comparação tolerante: ignora acento, caixa
// e separadores — "Recife - PE" == "recife pe"). Reusado pelo índice de
// municípios do IBGE pra casar prefixo digitado sem exigir acento certo.
export function normalizeForComparison(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}
