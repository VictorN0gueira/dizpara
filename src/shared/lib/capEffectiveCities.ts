import type { Municipio } from '@/shared/lib/municipiosIndex'
import type { NearbyCity } from '@/shared/lib/nearbyCities'

// Achado real do code-reviewer (2026-10-16): com raio de 200km o mapa podia
// mostrar até 263 cidades vizinhas, mas o backend só usa as 10 primeiras da
// string `location` (parseCommaList) -- não necessariamente as mais
// próximas, já que a ordem antes era "selecionadas + vizinhas na ordem que
// vieram". O usuário via um círculo de 200km no mapa mas a busca real só
// batia nas ~10 cidades que por acaso ficassem primeiro na string. Esta
// função decide, de forma determinística e testável, QUAIS cidades
// efetivamente entram na busca: selecionadas sempre primeiro (o usuário
// escolheu explicitamente), depois as vizinhas mais próximas até o teto.
export function capEffectiveCities(
  selected: Municipio[],
  nearby: NearbyCity[],
  max: number,
): Municipio[] {
  const remaining = Math.max(0, max - selected.length)
  // Ordena por distância aqui (não confia que o chamador já veio ordenado)
  // -- findCitiesWithinRadius já ordena, mas essa garantia não deveria
  // precisar atravessar dois módulos silenciosamente.
  const closestFirst = [...nearby].sort((a, b) => a.distanceKm - b.distanceKm)
  return [...selected, ...closestFirst.slice(0, remaining)]
}
