import { distanceKm } from '@/shared/lib/haversine'
import type { Municipio, MunicipiosIndex } from '@/shared/lib/municipiosIndex'

export interface NearbyCity extends Municipio {
  // Distância até a cidade-centro mais próxima (de todas as selecionadas).
  distanceKm: number
}

// Varre o índice inteiro (5571 municípios, scan linear — sub-milissegundo,
// não precisa de estrutura espacial) e devolve as cidades dentro do raio de
// QUALQUER uma das cidades-centro escolhidas, ordenadas da mais próxima pra
// mais distante. Usado pelo mapa de raio (RadiusMap) pra listar "cidades
// vizinhas" e pelo modal pra montar a lista final enviada ao backend.
export function findCitiesWithinRadius(
  index: MunicipiosIndex,
  centerCities: Municipio[],
  radiusKm: number,
): NearbyCity[] {
  if (radiusKm <= 0 || centerCities.length === 0) return []

  const centerCodes = new Set(centerCities.map(c => c.codigoIbge))
  const results: NearbyCity[] = []

  for (const entry of index.entries) {
    if (centerCodes.has(entry.codigoIbge)) continue

    let minDistance = Infinity
    for (const center of centerCities) {
      const d = distanceKm(center.lat, center.lng, entry.lat, entry.lng)
      if (d < minDistance) minDistance = d
    }

    if (minDistance <= radiusKm) {
      results.push({
        codigoIbge: entry.codigoIbge,
        nome: entry.nome,
        uf: entry.uf,
        lat: entry.lat,
        lng: entry.lng,
        distanceKm: minDistance,
      })
    }
  }

  results.sort((a, b) => a.distanceKm - b.distanceKm)
  return results
}
