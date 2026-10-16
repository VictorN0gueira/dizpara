import { useEffect, useMemo } from 'react'
import { MapContainer, TileLayer, Marker, Circle, useMap } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png'
import markerIcon from 'leaflet/dist/images/marker-icon.png'
import markerShadow from 'leaflet/dist/images/marker-shadow.png'
import { findCitiesWithinRadius, type NearbyCity } from '@/shared/lib/nearbyCities'
import type { Municipio, MunicipiosIndex } from '@/shared/lib/municipiosIndex'

// Gotcha conhecido do react-leaflet + bundlers (Vite/webpack): o ícone padrão
// do Leaflet resolve os caminhos das imagens via lógica própria que não
// enxerga os assets já processados pelo bundler — sem isso, o pino do mapa
// vira um quadrado cinza quebrado em produção. Roda 1x quando este chunk
// (lazy-loaded) é carregado.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- _getIconUrl não é público no tipo do leaflet, mas precisa ser removido em runtime
delete (L.Icon.Default.prototype as any)._getIconUrl
L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
})

const MIN_RADIUS_KM = 0
const MAX_RADIUS_KM = 200
const RADIUS_STEP_KM = 10
const DEFAULT_MAP_ZOOM = 10

interface RadiusMapProps {
  cities: Municipio[]
  radiusKm: number
  onRadiusChange: (radiusKm: number) => void
  index: MunicipiosIndex
  onNearbyCitiesChange?: (cities: NearbyCity[]) => void
}

// Enquadra o mapa pra mostrar todas as cidades + seus círculos de raio.
// Precisa estar DENTRO do MapContainer pra usar useMap() do react-leaflet.
function FitBoundsOnChange({ cities, radiusKm }: { cities: Municipio[]; radiusKm: number }) {
  const map = useMap()

  useEffect(() => {
    if (cities.length === 0) return
    let bounds: L.LatLngBounds | null = null
    for (const city of cities) {
      const circleBounds = L.circle([city.lat, city.lng], { radius: radiusKm * 1000 }).getBounds()
      bounds = bounds ? bounds.extend(circleBounds) : circleBounds
    }
    if (bounds) map.fitBounds(bounds, { padding: [24, 24] })
  }, [cities, radiusKm, map])

  return null
}

/**
 * Mapa visual do raio de busca — pino + círculo por cidade escolhida, slider
 * de 0 a 200km e lista das cidades vizinhas dentro do raio (Haversine contra
 * o índice completo do IBGE). Lazy-loaded (React.lazy) só quando o modo
 * "Escolher raio" é ligado — Leaflet + tiles do OSM não entram no bundle
 * principal.
 */
export function RadiusMap({ cities, radiusKm, onRadiusChange, index, onNearbyCitiesChange }: RadiusMapProps) {
  const nearbyCities = useMemo(
    () => findCitiesWithinRadius(index, cities, radiusKm),
    [index, cities, radiusKm],
  )

  useEffect(() => {
    onNearbyCitiesChange?.(nearbyCities)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onNearbyCitiesChange não deve re-disparar o efeito (callback do pai, sem identidade estável garantida)
  }, [nearbyCities])

  const mapCenter: [number, number] = cities.length > 0
    ? [cities[0].lat, cities[0].lng]
    : [-14.235, -51.9253] // centro aproximado do Brasil — só usado sem nenhuma cidade ainda

  return (
    <div className="space-y-3">
      <div className="rounded-xl border overflow-hidden h-64">
        <MapContainer center={mapCenter} zoom={DEFAULT_MAP_ZOOM} style={{ height: '100%', width: '100%' }}>
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          {cities.map(city => (
            <Marker key={city.codigoIbge} position={[city.lat, city.lng]} />
          ))}
          {cities.map(city => (
            <Circle
              key={city.codigoIbge}
              center={[city.lat, city.lng]}
              radius={radiusKm * 1000}
              pathOptions={{ color: '#06b6d4', fillColor: '#06b6d4', fillOpacity: 0.12 }}
            />
          ))}
          <FitBoundsOnChange cities={cities} radiusKm={radiusKm} />
        </MapContainer>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Raio de expansão</span>
          <span className="font-bold text-brand-cyan tabular-nums">
            {radiusKm === 0 ? 'Só a cidade exata' : `${radiusKm} km`}
          </span>
        </div>
        <input
          type="range"
          min={MIN_RADIUS_KM}
          max={MAX_RADIUS_KM}
          step={RADIUS_STEP_KM}
          value={radiusKm}
          onChange={e => onRadiusChange(Number(e.target.value))}
          className="w-full accent-brand-cyan"
        />
      </div>

      {nearbyCities.length > 0 && (
        <div className="rounded-xl border bg-muted/30 max-h-40 overflow-y-auto">
          <div className="divide-y divide-border/40">
            {nearbyCities.map(city => (
              <div key={city.codigoIbge} className="flex items-center justify-between px-3 py-1.5 text-xs">
                <span className="truncate">{city.nome} — {city.uf}</span>
                <span className="text-muted-foreground tabular-nums flex-shrink-0 ml-2">
                  {Math.round(city.distanceKm)} km
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
