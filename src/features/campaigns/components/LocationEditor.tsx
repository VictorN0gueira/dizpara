import { MapPin } from '@phosphor-icons/react'
import type { InteractiveMessage, LocationPayload } from '@/shared/lib/interactive/types'

function emptyLocation(): LocationPayload {
  return { latitude: 0, longitude: 0 }
}

/**
 * Editor de localização fixa (kind: 'location') — Fase 13 da feature de
 * interativas. Latitude/longitude nunca são interpoladas (coordenadas, não
 * texto — ver interactive-interpolate.ts); é sempre o mesmo ponto pra todo
 * destinatário (endereço da loja/consultório), nunca a localização do lead.
 */
export function LocationEditor({
  value,
  onChange,
}: {
  value: InteractiveMessage
  onChange: (next: InteractiveMessage) => void
}) {
  const loc = value.location ?? emptyLocation()

  function update(patch: Partial<LocationPayload>) {
    onChange({ ...value, location: { ...loc, ...patch } })
  }

  return (
    <div className="space-y-2">
      <p className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1.5">
        <MapPin size={12} /> Localização fixa
      </p>
      <div className="p-2.5 rounded-xl border bg-muted/20 space-y-2">
        <div className="grid grid-cols-2 gap-1.5">
          <div className="space-y-1">
            <label className="text-[10px] text-muted-foreground">Latitude</label>
            <input
              type="number"
              step="0.000001"
              value={Number.isNaN(loc.latitude) ? '' : loc.latitude}
              // Fase 24.5 (MÉDIO): Number('') retorna 0 — limpar o campo virava
              // silenciosamente uma coordenada "válida" (Golfo da Guiné) em vez
              // de ficar visivelmente vazio. NaN faz o validador rejeitar.
              onChange={e => update({ latitude: e.target.value === '' ? NaN : Number(e.target.value) })}
              placeholder="-8.047562"
              className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[10px] text-muted-foreground">Longitude</label>
            <input
              type="number"
              step="0.000001"
              value={Number.isNaN(loc.longitude) ? '' : loc.longitude}
              onChange={e => update({ longitude: e.target.value === '' ? NaN : Number(e.target.value) })}
              placeholder="-34.877003"
              className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
            />
          </div>
        </div>
        <input
          type="text"
          value={loc.name ?? ''}
          onChange={e => update({ name: e.target.value || undefined })}
          placeholder="Nome do local (opcional) — ex. Loja Centro"
          className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
        />
        <input
          type="text"
          value={loc.address ?? ''}
          onChange={e => update({ address: e.target.value || undefined })}
          placeholder="Endereço (opcional)"
          className="w-full border border-input rounded-lg px-2.5 py-1.5 text-xs bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 focus:border-brand-blue transition-colors"
        />
        <p className="text-[10px] text-muted-foreground">
          Dica: abra o local no Google Maps, clique com o botão direito no ponto exato e copie as coordenadas.
        </p>
      </div>
    </div>
  )
}
