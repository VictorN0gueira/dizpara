import L from 'leaflet'
import type { Municipio } from '@/shared/lib/municipiosIndex'

// Achado real de 3 revisores independentes (2026-10-16): L.circle(...).getBounds()
// precisa do círculo estar anexado a um mapa real (usa this._map internamente)
// -- um círculo standalone lança "Cannot read properties of undefined (reading
// 'layerPointToLatLng')", derrubando a página toda vez que o modo raio é
// ligado. O teste do componente mockava 'leaflet' inteiro e escondeu isso.
// L.LatLng.toBounds(sizeInMeters) é pura matemática (usa só a circunferência
// da Terra, sem depender de mapa) -- "cada borda fica sizeInMeters/2 metros
// de distância do ponto", por isso o tamanho passado é o DIÂMETRO (raio*2) em metros.
export function computeFitBounds(cities: Municipio[], radiusKm: number): L.LatLngBounds | null {
  if (cities.length === 0) return null
  let bounds: L.LatLngBounds | null = null
  for (const city of cities) {
    const circleBounds = L.latLng(city.lat, city.lng).toBounds(radiusKm * 2000)
    bounds = bounds ? bounds.extend(circleBounds) : circleBounds
  }
  return bounds
}
