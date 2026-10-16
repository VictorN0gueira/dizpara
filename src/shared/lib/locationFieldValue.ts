import type { Municipio } from '@/shared/lib/municipiosIndex'

// Combina as cidades escolhidas na autocomplete (CityAutocomplete) com o
// texto ainda não "clicado" (fallback de texto livre) numa única string,
// no mesmo formato que o campo `location` do formulário sempre aceitou
// ("Cidade - UF, Cidade - UF, texto livre"). Mantém o contrato existente
// com o backend (collect-leads/index.ts já separa por vírgula).
export function buildLocationFieldValue(cities: Municipio[], freeText: string): string {
  const parts = cities.map(c => `${c.nome} - ${c.uf}`)
  const trimmedFreeText = freeText.trim()
  if (trimmedFreeText) parts.push(trimmedFreeText)
  return parts.join(', ')
}
