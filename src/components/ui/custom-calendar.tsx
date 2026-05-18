import { useState, useRef, useEffect, useMemo, useCallback } from 'react'
import { createPortal } from 'react-dom'
import {
  CalendarBlank,
  CaretLeft,
  CaretRight,
  CaretDown,
  X,
  Clock,
} from '@phosphor-icons/react'

const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']
const MONTHS = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
]

interface CustomCalendarProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  className?: string
  withTime?: boolean
  minDate?: Date
}

export function CustomCalendar({
  value,
  onChange,
  placeholder = 'Selecionar data',
  className = '',
  withTime = false,
  minDate,
}: CustomCalendarProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [isMobile, setIsMobile] = useState(false)
  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties>({})
  const [viewMode, setViewMode] = useState<'days' | 'months'>('days')

  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  const dateStr = value?.split('T')[0] ?? ''
  const rawTime = value?.includes('T') ? value.split('T')[1]?.slice(0, 5) : ''
  const [localTime, setLocalTime] = useState(rawTime || '09:00')

  const [viewDate, setViewDate] = useState<Date>(() => {
    if (dateStr) {
      const d = new Date(dateStr + 'T12:00:00')
      if (!isNaN(d.getTime())) return d
    }
    return new Date()
  })

  useEffect(() => {
    if (dateStr) {
      const d = new Date(dateStr + 'T12:00:00')
      if (!isNaN(d.getTime())) setViewDate(d)
    }
  }, [dateStr])

  useEffect(() => {
    if (rawTime) setLocalTime(rawTime)
  }, [rawTime])

  const calculatePosition = useCallback(() => {
    if (!triggerRef.current) return
    const mobile = window.innerWidth < 768
    setIsMobile(mobile)
    if (mobile) {
      setPopoverStyle({ position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', width: 'min(340px, 92vw)', zIndex: 10000 })
      return
    }
    const rect = triggerRef.current.getBoundingClientRect()
    const calW = 320
    const calH = withTime ? 480 : 410
    const vpW = window.innerWidth
    const vpH = window.innerHeight
    let left = rect.left
    let top = rect.bottom + 8
    if (left + calW > vpW - 16) left = vpW - calW - 16
    if (left < 16) left = 16
    if (top + calH > vpH - 16) top = rect.top - calH - 8
    if (top < 16) top = 16
    setPopoverStyle({ position: 'fixed', top, left, width: calW, zIndex: 10000 })
  }, [withTime])

  useEffect(() => {
    if (!isOpen) return
    calculatePosition()
    window.addEventListener('resize', calculatePosition)
    window.addEventListener('scroll', calculatePosition, true)
    return () => {
      window.removeEventListener('resize', calculatePosition)
      window.removeEventListener('scroll', calculatePosition, true)
    }
  }, [isOpen, calculatePosition])

  function formatDs(date: Date) {
    const y = date.getFullYear()
    const m = String(date.getMonth() + 1).padStart(2, '0')
    const d = String(date.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }

  function changeMonth(offset: number) {
    setViewDate(prev => {
      const d = new Date(prev)
      d.setMonth(d.getMonth() + offset)
      return d
    })
  }

  function changeYear(offset: number) {
    setViewDate(prev => {
      const d = new Date(prev)
      d.setFullYear(d.getFullYear() + offset)
      return d
    })
  }

  function isDisabled(date: Date) {
    if (!minDate) return false
    const a = new Date(date.getFullYear(), date.getMonth(), date.getDate())
    const b = new Date(minDate.getFullYear(), minDate.getMonth(), minDate.getDate())
    return a < b
  }

  function handleDayClick(date: Date) {
    const ds = formatDs(date)
    if (withTime) {
      onChange(`${ds}T${localTime}`)
    } else {
      onChange(ds)
      setIsOpen(false)
    }
  }

  function handleTimeChange(t: string) {
    setLocalTime(t)
    if (dateStr) onChange(`${dateStr}T${t}`)
  }

  function handleClear() {
    onChange('')
    setIsOpen(false)
  }

  function handleToday() {
    const now = new Date()
    const ds = formatDs(now)
    if (withTime) {
      const h = String(now.getHours()).padStart(2, '0')
      const min = String(now.getMinutes()).padStart(2, '0')
      const t = `${h}:${min}`
      setLocalTime(t)
      onChange(`${ds}T${t}`)
      setViewDate(now)
    } else {
      onChange(ds)
      setViewDate(now)
      setIsOpen(false)
    }
  }

  const daysInMonth = useMemo(() => {
    const year = viewDate.getFullYear()
    const month = viewDate.getMonth()
    const total = new Date(year, month + 1, 0).getDate()
    const firstDay = new Date(year, month, 1).getDay()
    const prevLast = new Date(year, month, 0).getDate()
    const days: { day: number; currentMonth: boolean; date: Date }[] = []
    for (let i = firstDay - 1; i >= 0; i--)
      days.push({ day: prevLast - i, currentMonth: false, date: new Date(year, month - 1, prevLast - i) })
    for (let i = 1; i <= total; i++)
      days.push({ day: i, currentMonth: true, date: new Date(year, month, i) })
    for (let i = 1; i <= 42 - days.length; i++)
      days.push({ day: i, currentMonth: false, date: new Date(year, month + 1, i) })
    return days
  }, [viewDate])

  const displayValue = useMemo(() => {
    if (!dateStr) return ''
    const d = new Date(dateStr + 'T12:00:00')
    if (isNaN(d.getTime())) return ''
    const formatted = d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })
    if (withTime && localTime) return `${formatted} às ${localTime}`
    return formatted
  }, [dateStr, localTime, withTime])

  const popup = (
    <>
      {isOpen && (
        <>
          <div
            className="fixed inset-0 bg-black/40 backdrop-blur-[2px]"
            style={{ zIndex: 9999 }}
            onClick={() => setIsOpen(false)}
          />
          <div
            ref={popoverRef}
            className="bg-card border border-border rounded-3xl shadow-2xl p-5 select-none animate-scale-in"
            style={popoverStyle}
          >
            {isMobile && (
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-sm font-black text-foreground uppercase tracking-tight">
                  {withTime ? 'Agendar envio' : 'Escolher data'}
                </h3>
                <button onClick={() => setIsOpen(false)} className="p-1 rounded-full hover:bg-muted">
                  <X size={16} className="text-muted-foreground" />
                </button>
              </div>
            )}

            {/* Nav header */}
            <div className="flex items-center justify-between mb-4 pb-3 border-b">
              <button
                type="button"
                onClick={() => viewMode === 'days' ? changeMonth(-1) : changeYear(-1)}
                className="p-2 rounded-xl hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"
              >
                <CaretLeft size={15} weight="bold" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode(v => v === 'days' ? 'months' : 'days')}
                className="text-sm font-black uppercase tracking-wider text-foreground hover:text-brand-blue transition-colors"
              >
                {viewMode === 'days'
                  ? `${MONTHS[viewDate.getMonth()]} ${viewDate.getFullYear()}`
                  : viewDate.getFullYear()}
              </button>
              <button
                type="button"
                onClick={() => viewMode === 'days' ? changeMonth(1) : changeYear(1)}
                className="p-2 rounded-xl hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"
              >
                <CaretRight size={15} weight="bold" />
              </button>
            </div>

            {/* Days */}
            {viewMode === 'days' && (
              <>
                <div className="grid grid-cols-7 gap-0.5 mb-1.5">
                  {WEEKDAYS.map(d => (
                    <span key={d} className="text-[9px] font-black text-center text-muted-foreground/60 uppercase tracking-tight py-1">
                      {d}
                    </span>
                  ))}
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {daysInMonth.map((d, i) => {
                    const ds = formatDs(d.date)
                    const sel = dateStr === ds
                    const today = new Date().toDateString() === d.date.toDateString()
                    const disabled = isDisabled(d.date)
                    return (
                      <button
                        type="button"
                        key={i}
                        disabled={disabled || !d.currentMonth}
                        onClick={() => handleDayClick(d.date)}
                        className={[
                          'aspect-square rounded-xl text-xs font-bold transition-all flex items-center justify-center relative',
                          !d.currentMonth ? 'text-muted-foreground/20 cursor-default' :
                            disabled ? 'text-muted-foreground/30 cursor-not-allowed' :
                              'text-foreground',
                          sel
                            ? 'bg-brand-blue !text-white shadow-lg shadow-brand-blue/30 ring-2 ring-brand-blue ring-offset-1 dark:ring-offset-card'
                            : d.currentMonth && !disabled ? 'hover:bg-muted' : '',
                        ].join(' ')}
                      >
                        {d.day}
                        {today && !sel && d.currentMonth && (
                          <span className="absolute bottom-0.5 left-1/2 -translate-x-1/2 w-1 h-1 bg-brand-cyan rounded-full" />
                        )}
                      </button>
                    )
                  })}
                </div>
              </>
            )}

            {/* Months */}
            {viewMode === 'months' && (
              <div className="grid grid-cols-3 gap-2">
                {MONTHS.map((m, i) => {
                  const sel = viewDate.getMonth() === i
                  const cur = new Date().getMonth() === i && new Date().getFullYear() === viewDate.getFullYear()
                  return (
                    <button
                      type="button"
                      key={m}
                      onClick={() => {
                        const d = new Date(viewDate)
                        d.setMonth(i)
                        setViewDate(d)
                        setViewMode('days')
                      }}
                      className={[
                        'py-3 rounded-xl text-xs font-black transition-all text-center',
                        sel
                          ? 'bg-brand-blue text-white shadow-lg shadow-brand-blue/25'
                          : 'text-foreground hover:bg-muted',
                        cur && !sel ? 'ring-1 ring-inset ring-brand-blue/40' : '',
                      ].join(' ')}
                    >
                      {m.slice(0, 3)}
                    </button>
                  )
                })}
              </div>
            )}

            {/* Time picker */}
            {withTime && viewMode === 'days' && (
              <div className="mt-4 pt-3 border-t">
                <label className="text-[10px] font-black text-muted-foreground uppercase tracking-wider block mb-2">
                  Horário do envio
                </label>
                <div className={`flex items-center gap-2 px-3 py-2.5 rounded-xl border transition-all ${
                  dateStr ? 'bg-muted/30 border-brand-blue/30' : 'bg-muted/20 border-border'
                }`}>
                  <Clock size={14} className="text-brand-blue flex-shrink-0" />
                  <input
                    type="time"
                    value={localTime}
                    onChange={e => handleTimeChange(e.target.value)}
                    disabled={!dateStr}
                    className="flex-1 text-sm font-bold bg-transparent border-none outline-none text-foreground disabled:opacity-40"
                  />
                </div>
                {!dateStr && (
                  <p className="text-[10px] text-muted-foreground mt-1.5">Selecione uma data primeiro</p>
                )}
              </div>
            )}

            {/* Footer */}
            <div className="mt-4 pt-3 border-t flex gap-2">
              <button
                type="button"
                onClick={handleClear}
                className="flex-1 py-2.5 text-xs font-black text-muted-foreground hover:text-destructive uppercase tracking-widest transition-colors hover:bg-destructive/5 rounded-xl"
              >
                Limpar
              </button>
              <button
                type="button"
                onClick={handleToday}
                className="flex-1 py-2.5 text-xs font-black text-brand-blue uppercase tracking-widest transition-colors hover:bg-brand-blue/5 rounded-xl"
              >
                Hoje
              </button>
            </div>
          </div>
        </>
      )}
    </>
  )

  return (
    <div className={`relative ${className}`}>
      <button
        type="button"
        ref={triggerRef}
        onClick={() => setIsOpen(o => !o)}
        className={[
          'w-full flex items-center justify-between px-4 py-3 rounded-xl border text-left transition-all bg-background',
          isOpen
            ? 'border-brand-blue ring-2 ring-brand-blue/20'
            : 'border-input hover:border-muted-foreground/40',
        ].join(' ')}
      >
        <div className="flex items-center gap-3 min-w-0">
          <CalendarBlank
            size={15}
            weight="fill"
            className={isOpen ? 'text-brand-blue' : 'text-muted-foreground'}
          />
          <span className={`text-sm truncate ${displayValue ? 'font-semibold text-foreground' : 'text-muted-foreground'}`}>
            {displayValue || placeholder}
          </span>
        </div>
        <CaretDown
          size={13}
          weight="bold"
          className={`text-muted-foreground transition-transform duration-300 flex-shrink-0 ml-2 ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>
      {typeof document !== 'undefined' && createPortal(popup, document.body)}
    </div>
  )
}
