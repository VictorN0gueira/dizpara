import { useState, useRef, useEffect } from 'react'
import { X, Plus, Tag as TagIcon } from '@phosphor-icons/react'

interface TagPickerProps {
  value: string[]
  onChange: (tags: string[]) => void
  suggestions?: string[]
  placeholder?: string
  disabled?: boolean
}

/**
 * Seletor de tags com autocomplete + criar inline.
 * - Mostra as tags atuais como chips removíveis
 * - Sugestões filtradas pelo que o usuário digita (case-insensitive)
 * - Enter, vírgula ou clique cria/seleciona a tag
 * - Backspace em campo vazio remove a última tag
 * - Dedup case-insensitive
 */
export function TagPicker({ value, onChange, suggestions = [], placeholder, disabled }: TagPickerProps) {
  const [input, setInput] = useState('')
  const [open, setOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const trimmed = input.trim()
  const normalized = trimmed.toLowerCase()
  const selectedSet = new Set(value.map(v => v.toLowerCase()))

  const filtered = suggestions
    .filter(s => !selectedSet.has(s.toLowerCase()))
    .filter(s => !trimmed || s.toLowerCase().includes(normalized))
    .slice(0, 8)

  const exactMatch = suggestions.some(s => s.toLowerCase() === normalized)
  const canCreate = trimmed.length > 0 && !exactMatch && !selectedSet.has(normalized)

  function addTag(tag: string) {
    const t = tag.trim()
    if (!t || selectedSet.has(t.toLowerCase())) return
    onChange([...value, t])
    setInput('')
    inputRef.current?.focus()
  }

  function removeTag(tag: string) {
    onChange(value.filter(v => v !== tag))
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
      if (trimmed) addTag(trimmed)
    } else if (e.key === 'Backspace' && !input && value.length > 0) {
      removeTag(value[value.length - 1])
    } else if (e.key === 'Escape') {
      setOpen(false)
      inputRef.current?.blur()
    }
  }

  // Fecha o dropdown ao clicar fora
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
        <TagIcon size={14} className="text-muted-foreground flex-shrink-0" />
        {value.map(t => (
          <span
            key={t}
            className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-brand-cyan/10 text-brand-cyan text-xs font-medium border border-brand-cyan/25"
          >
            {t}
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); removeTag(t) }}
              className="hover:bg-brand-cyan/25 rounded-full p-0.5 transition-colors"
              disabled={disabled}
              aria-label={`Remover tag ${t}`}
            >
              <X size={9} weight="bold" />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          type="text"
          value={input}
          onChange={e => { setInput(e.target.value); setOpen(true) }}
          onFocus={() => setOpen(true)}
          onKeyDown={handleKeyDown}
          placeholder={value.length === 0 ? (placeholder ?? 'Digite ou selecione tags...') : ''}
          disabled={disabled}
          className="flex-1 min-w-[120px] bg-transparent outline-none text-sm placeholder:text-muted-foreground"
        />
      </div>

      {open && (filtered.length > 0 || canCreate) && (
        <div className="absolute top-full left-0 right-0 mt-1 z-20 max-h-56 overflow-y-auto rounded-xl border bg-card shadow-xl divide-y divide-border/40">
          {filtered.map(s => (
            <button
              key={s}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => addTag(s)}
              className="w-full text-left px-3 py-2 text-sm hover:bg-muted/60 transition-colors flex items-center gap-2"
            >
              <TagIcon size={11} className="text-brand-cyan flex-shrink-0" weight="fill" />
              <span className="flex-1 truncate">{s}</span>
              <span className="text-[10px] text-muted-foreground">selecionar</span>
            </button>
          ))}
          {canCreate && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => addTag(trimmed)}
              className="w-full text-left px-3 py-2 text-sm hover:bg-brand-cyan/5 transition-colors flex items-center gap-2 text-brand-cyan font-semibold"
            >
              <Plus size={12} weight="bold" className="flex-shrink-0" />
              <span className="flex-1 truncate">Criar &ldquo;{trimmed}&rdquo;</span>
              <span className="text-[10px] font-normal text-brand-cyan/70">nova tag</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}
