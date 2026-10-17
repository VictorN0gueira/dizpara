import { allocateCityTargets, rebalanceWeights } from '@/shared/lib/cityWeights'
import type { Municipio } from '@/shared/lib/municipiosIndex'

interface CityWeightSlidersProps {
  cities: Municipio[]
  weights: Record<string, number>
  onWeightsChange: (weights: Record<string, number>) => void
  onReset: () => void
  maxResults: number
}

/**
 * Sliders de distribuição de leads por cidade, um por cidade em `cities`.
 * Cada linha mostra nome — UF, o peso atual (%) e o nº de leads que esse
 * peso vai gerar (calculado com `allocateCityTargets`, o mesmo algoritmo do
 * backend). Arrastar um slider redistribui o espaço restante entre as
 * outras cidades via `rebalanceWeights`, preservando a proporção entre elas
 * -- igual ao próprio slider de raio (`radius-map.tsx`), cujas classes
 * Tailwind são reaproveitadas aqui pra manter o mesmo visual.
 */
export function CityWeightSliders({ cities, weights, onWeightsChange, onReset, maxResults }: CityWeightSlidersProps) {
  const targets = allocateCityTargets(cities.map(c => weights[c.codigoIbge] ?? 0), maxResults)

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground">Distribuição de leads por cidade</span>
        <button
          type="button"
          onClick={onReset}
          className="font-semibold text-brand-cyan hover:underline"
        >
          Redefinir para igual
        </button>
      </div>

      <div className="space-y-3">
        {cities.map((city, index) => {
          const weight = weights[city.codigoIbge] ?? 0
          const target = targets[index] ?? 0

          return (
            <div key={city.codigoIbge} className="space-y-1.5">
              <div className="flex items-center justify-between text-sm">
                <span className="truncate">{city.nome} — {city.uf}</span>
                <span className="font-bold text-brand-cyan tabular-nums">
                  {weight}% · {target} {target === 1 ? 'lead' : 'leads'}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={weight}
                onChange={e => onWeightsChange(rebalanceWeights(weights, city.codigoIbge, Number(e.target.value)))}
                className="w-full accent-brand-cyan"
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}
