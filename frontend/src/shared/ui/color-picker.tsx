import { useState, useRef, useCallback, useEffect } from 'react'
import * as PopoverPrimitive from '@radix-ui/react-popover'
import { Check } from '@phosphor-icons/react'
import { cn } from '@/shared/lib/utils'

// ── Conversões de cor ─────────────────────────────────────────────────────────

function hexToHsv(hex: string): [number, number, number] {
  const sanitized = hex.replace('#', '').padEnd(6, '0')
  const r = parseInt(sanitized.slice(0, 2), 16) / 255
  const g = parseInt(sanitized.slice(2, 4), 16) / 255
  const b = parseInt(sanitized.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d !== 0) {
    if (max === r) h = 60 * (((g - b) / d + 6) % 6)
    else if (max === g) h = 60 * ((b - r) / d + 2)
    else h = 60 * ((r - g) / d + 4)
  }
  return [h, max === 0 ? 0 : d / max, max]
}

function hsvToHex(h: number, s: number, v: number): string {
  const k = (n: number) => (n + h / 60) % 6
  const f = (n: number) => v - v * s * Math.max(0, Math.min(k(n), 4 - k(n), 1))
  const toHex = (x: number) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')
  return `#${toHex(f(5))}${toHex(f(3))}${toHex(f(1))}`
}

function isValidHex(hex: string) {
  return /^#[0-9a-fA-F]{6}$/.test(hex)
}

// ── Componente interno do picker ──────────────────────────────────────────────

function ColorPickerContent({
  value,
  onChange,
}: {
  value: string
  onChange: (hex: string) => void
}) {
  const safeHex = isValidHex(value) ? value : '#09C0E0'
  const [h, s, v] = hexToHsv(safeHex)
  const [hue, setHue] = useState(h)
  const [sat, setSat] = useState(s)
  const [val, setVal] = useState(v)
  const [hexInput, setHexInput] = useState(safeHex)

  // Sincronizar se valor externo mudar
  useEffect(() => {
    if (isValidHex(value) && value !== hsvToHex(hue, sat, val)) {
      const [nh, ns, nv] = hexToHsv(value)
      setHue(nh); setSat(ns); setVal(nv)
      setHexInput(value)
    }
  }, [value]) // eslint-disable-line react-hooks/exhaustive-deps

  const svRef = useRef<HTMLDivElement>(null)
  const hueRef = useRef<HTMLDivElement>(null)
  const draggingSv = useRef(false)
  const draggingHue = useRef(false)

  const emitColor = useCallback((newH: number, newS: number, newV: number) => {
    const hex = hsvToHex(newH, newS, newV)
    setHexInput(hex)
    onChange(hex)
  }, [onChange])

  // ── SV picker ────────────────────────────────────────────────────────────────
  const handleSvPointer = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const rect = svRef.current!.getBoundingClientRect()
    const newS = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const newV = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / rect.height))
    setSat(newS); setVal(newV)
    emitColor(hue, newS, newV)
  }, [hue, emitColor])

  const onSvDown = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingSv.current = true
    svRef.current?.setPointerCapture(e.pointerId)
    handleSvPointer(e)
  }
  const onSvMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingSv.current) handleSvPointer(e)
  }
  const onSvUp = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingSv.current = false
    svRef.current?.releasePointerCapture(e.pointerId)
  }

  // ── Hue slider ───────────────────────────────────────────────────────────────
  const handleHuePointer = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const rect = hueRef.current!.getBoundingClientRect()
    const newH = Math.max(0, Math.min(360, ((e.clientX - rect.left) / rect.width) * 360))
    setHue(newH)
    emitColor(newH, sat, val)
  }, [sat, val, emitColor])

  const onHueDown = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingHue.current = true
    hueRef.current?.setPointerCapture(e.pointerId)
    handleHuePointer(e)
  }
  const onHueMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingHue.current) handleHuePointer(e)
  }
  const onHueUp = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingHue.current = false
    hueRef.current?.releasePointerCapture(e.pointerId)
  }

  // ── Hex input ────────────────────────────────────────────────────────────────
  const onHexChange = (raw: string) => {
    const normalized = raw.startsWith('#') ? raw : `#${raw}`
    setHexInput(normalized)
    if (isValidHex(normalized)) {
      const [nh, ns, nv] = hexToHsv(normalized)
      setHue(nh); setSat(ns); setVal(nv)
      onChange(normalized)
    }
  }

  const hueColor = hsvToHex(hue, 1, 1)
  const currentHex = hsvToHex(hue, sat, val)

  return (
    <div className="w-56 p-3 space-y-3">
      {/* SV picker */}
      <div
        ref={svRef}
        className="relative h-36 rounded-xl overflow-hidden cursor-crosshair select-none touch-none"
        style={{ background: hueColor }}
        onPointerDown={onSvDown}
        onPointerMove={onSvMove}
        onPointerUp={onSvUp}
      >
        {/* White gradient (left→right: white→transparent) */}
        <div className="absolute inset-0" style={{ background: 'linear-gradient(to right, #ffffff, transparent)' }} />
        {/* Black gradient (top→bottom: transparent→black) */}
        <div className="absolute inset-0" style={{ background: 'linear-gradient(to bottom, transparent, #000000)' }} />
        {/* Cursor */}
        <div
          className="absolute w-4 h-4 rounded-full border-2 border-white shadow-md pointer-events-none -translate-x-1/2 -translate-y-1/2"
          style={{ left: `${sat * 100}%`, top: `${(1 - val) * 100}%`, background: currentHex }}
        />
      </div>

      {/* Hue slider */}
      <div
        ref={hueRef}
        className="relative h-3 rounded-full cursor-pointer select-none touch-none"
        style={{ background: 'linear-gradient(to right, #ff0000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000)' }}
        onPointerDown={onHueDown}
        onPointerMove={onHueMove}
        onPointerUp={onHueUp}
      >
        <div
          className="absolute w-4 h-4 rounded-full border-2 border-white shadow-md pointer-events-none -translate-x-1/2 -translate-y-1/2 top-1/2"
          style={{ left: `${(hue / 360) * 100}%`, background: hueColor }}
        />
      </div>

      {/* Preview + Hex input */}
      <div className="flex items-center gap-2">
        <div
          className="w-8 h-8 flex-shrink-0 rounded-lg border border-border shadow-sm"
          style={{ background: currentHex }}
        />
        <div className="flex-1 relative">
          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground font-mono select-none">#</span>
          <input
            value={hexInput.replace('#', '')}
            onChange={e => onHexChange(e.target.value)}
            maxLength={7}
            className="w-full pl-6 pr-2.5 py-1.5 text-xs font-mono border border-input rounded-lg bg-background focus:outline-none focus:ring-2 focus:ring-brand-blue/30 uppercase"
            placeholder="09C0E0"
          />
        </div>
      </div>
    </div>
  )
}

// ── Componente público exportado ──────────────────────────────────────────────

interface ColorPickerProps {
  value: string
  onChange: (hex: string) => void
  presets?: string[]
  className?: string
}

/**
 * Substitui <input type="color"> com um popover customizado no design do sistema.
 * Renderiza o botão "+" (ou swatch da cor customizada se !presets.includes(value)).
 */
export function ColorPickerTrigger({ value, onChange, presets = [], className }: ColorPickerProps) {
  const isCustom = presets.length > 0 && !presets.includes(value)

  return (
    <PopoverPrimitive.Root>
      <PopoverPrimitive.Trigger asChild>
        <button
          type="button"
          className={cn(
            'w-7 h-7 rounded-lg border-2 border-dashed border-muted-foreground/40 flex items-center justify-center cursor-pointer hover:border-foreground transition-colors flex-shrink-0',
            className,
          )}
          style={{ background: isCustom ? value : 'transparent' }}
          title="Cor personalizada"
        >
          {isCustom
            ? <Check size={13} className="text-white" weight="bold" />
            : <span className="text-[9px] text-muted-foreground font-bold select-none">+</span>
          }
        </button>
      </PopoverPrimitive.Trigger>

      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="bottom"
          align="start"
          sideOffset={8}
          className="z-[200] rounded-2xl border border-border bg-card shadow-xl animate-in fade-in zoom-in-95 duration-150 outline-none"
        >
          <ColorPickerContent value={value} onChange={onChange} />
          <PopoverPrimitive.Arrow className="fill-border" />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}
