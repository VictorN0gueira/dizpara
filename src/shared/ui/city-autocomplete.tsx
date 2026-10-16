import { useState, useRef, useEffect } from 'react'
import { X, MapPin } from '@phosphor-icons/react'
import { searchMunicipiosByPrefix, type Municipio, type MunicipiosIndex } from '@/shared/lib/municipiosIndex'

interface CityAutocompleteProps {
  value: Municipio[]
  onChange: (cities: Municipio[]) => void
  index: MunicipiosIndex
  onInputChange?: (text: string) => void
  placeholder?: string
  disabled?: boolean
  maxCities?: number
}

const DEFAULT_MAX_CITIES = 10
const SUGGESTION_LIMIT = 8

/**
 * Autocomplete de cidades do IBGE com chips, modelado no TagPicker.
 * - Sugere por prefixo (nome inteiro ou qualquer palavra), tolerante a
 *   acento/caixa via municipiosIndex
 * - Clicar numa sugestão adiciona a cidade (Municipio completo, com
 *   codigoIbge/uf/lat/lng) e limpa o campo
 * - Backspace em campo vazio remove a última cidade selecionada
 * - onInputChange repassa o texto bruto pro pai usar como fallback de
 *   texto livre quando nada foi selecionado (LeadSearchModal, Fase 2)
 */
export function CityAutocomplete({
  value,
  onChange,
  index,
  onInputChange,
  placeholder,
  disabled,
  maxCities = DEFAULT_MAX_CITIES,
}: CityAutocompleteProps) {
  const [input, setInput] = useState('')
  const [open, setOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const atLimit = value.length >= maxCities
  const selectedCodes = new Set(value.map(c => c.codigoIbge))
  const suggestions = atLimit
    ? []
    : searchMunicipiosByPrefix(index, input, SUGGESTION_LIMIT + value.length).filter(
        m => !selectedCodes.has(m.codigoIbge),
      ).slice(0, SUGGESTION_LIMIT)

  function addCity(city: Municipio) {
    if (selectedCodes.has(city.codigoIbge) || atLimit) return
    onChange([...value, city])
    setInput('')
    onInputChange?.('')
    inputRef.current?.focus()
  }

  function removeCity(codigoIbge: string) {
    onChange(value.filter(c => c.codigoIbge !== codigoIbge))
  }

  function handleInputChange(text: string) {
    setInput(text)
    setOpen(true)
    onInputChange?.(text)
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Backspace' && !input && value.length > 0) {
      removeCity(value[value.length - 1].codigoIbge)
    } else if (e.key === 'Escape') {
      setOpen(false)
      inputRef.current?.blur()
    }
  }

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [])

  return (
    <div ref={containerRef} className="relative">
      <div
        className={`flex flex-wrap items-center gap-1.5 p-2 pl-3 rounded-xl border border-input bg-background min-h-[42px] transition-all ${
          open ? 'ring-2 ring-brand-blue/30 border-brand-blue/40' : ''
        } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-text'}`}
        onClick={() => !disabled && inputRef.current?.focus()}
      >
        <MapPin size={14} className="text-muted-foreground flex-shrink-0" />
        {value.map(city => (
          <span
            key={city.codigoIbge}
            className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-brand-cyan/10 text-brand-cyan text-xs font-medium border border-brand-cyan/25"
          >
            {city.nome} — {city.uf}
            <button
              type="button"
              onClick={e => { e.stopPropagation(); removeCity(city.codigoIbge) }}
              className="hover:bg-brand-cyan/25 rounded-full p-0.5 transition-colors"
              disabled={disabled}
              aria-label={`Remover ${city.nome}`}
            >
              <X size={9} weight="bold" />
            </button>
          </span>
        ))}
        {!atLimit && (
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={e => handleInputChange(e.target.value)}
            onFocus={() => setOpen(true)}
            onKeyDown={handleKeyDown}
            placeholder={value.length === 0 ? (placeholder ?? 'Ex: São Paulo, Rio de Janeiro...') : ''}
            disabled={disabled}
            className="flex-1 min-w-[120px] bg-transparent outline-none text-sm placeholder:text-muted-foreground"
          />
        )}
      </div>

      {open && suggestions.length > 0 && (
        <div className="absolute top-full left-0 right-0 mt-1 z-20 max-h-56 overflow-y-auto rounded-xl border bg-card shadow-xl divide-y divide-border/40">
          {suggestions.map(city => (
            <button
              key={city.codigoIbge}
              type="button"
              onMouseDown={e => e.preventDefault()}
              onClick={() => addCity(city)}
              className="w-full text-left px-3 py-2 text-sm hover:bg-muted/60 transition-colors flex items-center gap-2"
            >
              <MapPin size={11} className="text-brand-cyan flex-shrink-0" weight="fill" />
              <span className="flex-1 truncate">{city.nome} — {city.uf}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
