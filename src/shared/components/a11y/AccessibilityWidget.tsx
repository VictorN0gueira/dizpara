import { useState, useRef, useEffect, useCallback } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  PersonArmsSpread, TextAa, CircleHalf, DropHalf, PauseCircle,
  TextUnderline, TextT, Ruler, ArrowCounterClockwise, Minus, Plus, X,
} from '@phosphor-icons/react'
import { useAccessibility, type A11yBooleanKey } from '@/features/a11y/AccessibilityContext'
import { cn } from '@/shared/lib/utils'

interface ToggleOption {
  key: A11yBooleanKey
  label: string
  Icon: React.ElementType
}

// 5 ajustes que viram classe CSS (.a11y-*, ver index.css) + guia de leitura
// (overlay renderizado abaixo, sem classe própria) — o sexto item "igual a
// vnone" pedido pelo dono, mais os dois acrescentados na conversa (níveis de
// texto, que têm UI própria acima da lista, e esta guia).
const TOGGLE_OPTIONS: ToggleOption[] = [
  { key: 'highContrast', label: 'Alto contraste', Icon: CircleHalf },
  { key: 'grayscale', label: 'Escala de cinza', Icon: DropHalf },
  { key: 'noAnimations', label: 'Pausar animações', Icon: PauseCircle },
  { key: 'underlineLinks', label: 'Sublinhar links', Icon: TextUnderline },
  { key: 'readableFont', label: 'Fonte legível', Icon: TextT },
  { key: 'readingGuide', label: 'Guia de leitura', Icon: Ruler },
]

// Régua horizontal fina que acompanha o Y do cursor — ajuda quem tem
// dificuldade de manter a linha de leitura em textos longos. Só existe com
// mouse de verdade (nunca ativa em touch, que não dispara mousemove) e
// desliga sozinha se o ponteiro sair da janela.
function ReadingGuide() {
  const [y, setY] = useState<number | null>(null)

  useEffect(() => {
    let raf = 0
    function handleMove(e: MouseEvent) {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => setY(e.clientY))
    }
    function handleLeave() { setY(null) }
    window.addEventListener('mousemove', handleMove)
    document.addEventListener('mouseleave', handleLeave)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('mousemove', handleMove)
      document.removeEventListener('mouseleave', handleLeave)
    }
  }, [])

  if (y === null) return null
  return (
    <div
      aria-hidden="true"
      className="fixed left-0 right-0 pointer-events-none z-[149]"
      style={{ top: y - 18, height: 36, background: 'rgba(188,227,79,0.22)', borderTop: '1px solid rgba(10,10,147,0.35)', borderBottom: '1px solid rgba(10,10,147,0.35)' }}
    />
  )
}

function getBrightness(el: Element): number | null {
  let current: Element | null = el
  while (current && current !== document.documentElement) {
    const bg = window.getComputedStyle(current).backgroundColor
    const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/)
    if (m) {
      const alpha = m[4] !== undefined ? parseFloat(m[4]) : 1
      if (alpha > 0.3) {
        return (parseInt(m[1], 10) * 299 + parseInt(m[2], 10) * 587 + parseInt(m[3], 10) * 114) / 1000
      }
    }
    current = current.parentElement
  }
  return null
}

export function AccessibilityWidget() {
  const { state, isPublicRoute, activeCount, toggle, increaseFontLevel, decreaseFontLevel, reset } = useAccessibility()
  const [open, setOpen] = useState(false)
  const [isDark, setIsDark] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  // Marca se o painel já abriu alguma vez -- sem isso, o efeito de restaurar
  // foco (abaixo) devolveria o foco pro botão gatilho já na montagem inicial
  // (open começa false), roubando o foco de qualquer elemento que o usuário
  // já estivesse usando na página antes do widget sequer existir.
  const hasOpenedRef = useRef(false)

  // Achado real de revisão: role="dialog" sem gestão de foco é pior que não
  // ter -- sinaliza semântica modal pra leitor de tela sem entregar o
  // comportamento (sem isso, Tab escapava pro conteúdo atrás do painel e o
  // foco não voltava pro botão ao fechar). Move foco pro botão fechar ao
  // abrir, e de volta pro gatilho ao fechar por qualquer via (Esc, clique
  // fora, botão X) -- não é um trap completo (o painel não é modal de
  // verdade, o fundo continua interativo de propósito), mas cobre o caso
  // que mais importa: nunca perder o foco "no limbo".
  useEffect(() => {
    if (open) {
      hasOpenedRef.current = true
      closeBtnRef.current?.focus()
    } else if (hasOpenedRef.current) {
      btnRef.current?.focus()
    }
  }, [open])

  // Cosmético: mantém o botão legível sobre fundos claros/escuros variados ao
  // longo da página (a landing alterna seções brancas e azul-escuras) — não
  // tem relação com os ajustes de acessibilidade em si.
  const checkBackground = useCallback(() => {
    const btn = btnRef.current
    if (!btn) return
    const rect = btn.getBoundingClientRect()
    const elements = document.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    for (const el of elements) {
      if (el === btn || btn.contains(el)) continue
      const brightness = getBrightness(el)
      if (brightness !== null) { setIsDark(brightness < 140); return }
    }
  }, [])

  useEffect(() => {
    if (!isPublicRoute) return
    checkBackground()
    let timeout = 0
    function onScrollOrResize() {
      window.clearTimeout(timeout)
      timeout = window.setTimeout(checkBackground, 150)
    }
    window.addEventListener('scroll', onScrollOrResize, { passive: true })
    window.addEventListener('resize', onScrollOrResize)
    return () => {
      window.clearTimeout(timeout)
      window.removeEventListener('scroll', onScrollOrResize)
      window.removeEventListener('resize', onScrollOrResize)
    }
  }, [isPublicRoute, checkBackground])

  useEffect(() => {
    if (!open) return
    function handleKey(e: KeyboardEvent) { if (e.key === 'Escape') setOpen(false) }
    function handleClick(e: MouseEvent) {
      if (panelRef.current && !panelRef.current.contains(e.target as Node) && !btnRef.current?.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('keydown', handleKey)
    document.addEventListener('mousedown', handleClick)
    return () => {
      document.removeEventListener('keydown', handleKey)
      document.removeEventListener('mousedown', handleClick)
    }
  }, [open])

  if (!isPublicRoute) return null

  return (
    <>
      {state.readingGuide && <ReadingGuide />}
      <div
        ref={panelRef}
        className="fixed right-0 bottom-40 sm:bottom-auto sm:top-1/2 sm:-translate-y-1/2 z-[150] flex items-center"
        style={{ direction: 'rtl' }}
      >
        <AnimatePresence>
          {open && (
            <motion.div
              initial={{ opacity: 0, x: 16, scale: 0.96 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 16, scale: 0.96 }}
              transition={{ duration: 0.18, ease: [0.4, 0, 0.2, 1] }}
              style={{ direction: 'ltr' }}
              // group, não dialog: é um painel não-modal (o fundo continua
              // interativo, fecha em clique fora) -- role="dialog" prometeria
              // semântica modal que o componente nunca implementou de fato.
              role="group"
              aria-label="Opções de acessibilidade"
              className="mr-2 w-[min(15rem,calc(100vw-2.5rem))] rounded-2xl border border-border bg-white shadow-2xl overflow-hidden max-h-[calc(100svh-7rem)] flex flex-col"
            >
              <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border">
                <div>
                  <p className="text-sm font-bold text-foreground">Acessibilidade</p>
                  {activeCount > 0 && (
                    <p className="text-[11px] text-muted-foreground">{activeCount} ativo{activeCount !== 1 ? 's' : ''}</p>
                  )}
                </div>
                <button
                  ref={closeBtnRef}
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Fechar opções de acessibilidade"
                  className="w-7 h-7 flex items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                >
                  <X size={14} weight="bold" />
                </button>
              </div>

              <div className="px-4 py-3 border-b border-border">
                <p className="text-xs font-medium text-muted-foreground mb-2 flex items-center gap-1.5">
                  <TextAa size={14} weight="bold" aria-hidden="true" />
                  Tamanho do texto
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={decreaseFontLevel}
                    disabled={state.fontLevel === 0}
                    aria-label="Diminuir tamanho do texto"
                    className="flex-1 h-8 flex items-center justify-center rounded-lg border border-border text-foreground hover:bg-muted transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                  >
                    <Minus size={14} weight="bold" />
                  </button>
                  <span className="text-xs font-semibold text-foreground w-10 text-center tabular-nums" aria-live="polite">
                    {100 + state.fontLevel * 10}%
                  </span>
                  <button
                    type="button"
                    onClick={increaseFontLevel}
                    disabled={state.fontLevel === 3}
                    aria-label="Aumentar tamanho do texto"
                    className="flex-1 h-8 flex items-center justify-center rounded-lg border border-border text-foreground hover:bg-muted transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                  >
                    <Plus size={14} weight="bold" />
                  </button>
                </div>
              </div>

              <ul className="py-1 overflow-y-auto">
                {TOGGLE_OPTIONS.map(({ key, label, Icon }) => {
                  const active = state[key]
                  return (
                    <li key={key}>
                      <button
                        type="button"
                        onClick={() => toggle(key)}
                        aria-pressed={active}
                        className={cn(
                          'w-full flex items-center gap-3 px-4 py-2.5 text-sm transition-colors text-left',
                          active ? 'bg-primary/10 text-primary font-medium' : 'text-foreground hover:bg-muted',
                        )}
                      >
                        <Icon size={16} weight={active ? 'fill' : 'regular'} className="shrink-0" aria-hidden="true" />
                        <span>{label}</span>
                        {active && <span className="ml-auto w-1.5 h-1.5 rounded-full bg-primary shrink-0" aria-hidden="true" />}
                      </button>
                    </li>
                  )
                })}
              </ul>

              {activeCount > 0 && (
                <button
                  type="button"
                  onClick={reset}
                  className="flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-medium text-muted-foreground hover:text-foreground border-t border-border transition-colors"
                >
                  <ArrowCounterClockwise size={13} weight="bold" aria-hidden="true" />
                  Resetar tudo
                </button>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        <button
          ref={btnRef}
          type="button"
          onClick={() => setOpen(v => !v)}
          aria-expanded={open}
          aria-haspopup="true"
          aria-label="Abrir opções de acessibilidade"
          className={cn(
            'relative flex items-center justify-center w-11 h-11 rounded-l-xl shadow-lg transition-colors duration-300',
            isDark ? 'bg-white text-[#0A0A93]' : 'bg-[#0A0A93] text-white',
          )}
        >
          <PersonArmsSpread size={20} weight="bold" aria-hidden="true" />
          {!open && activeCount > 0 && (
            <span
              aria-hidden="true"
              className="absolute -top-1 -left-1 w-4 h-4 rounded-full bg-[#BCE34F] text-[#0A0A93] text-[10px] font-bold flex items-center justify-center"
            >
              {activeCount}
            </span>
          )}
        </button>
      </div>
    </>
  )
}
