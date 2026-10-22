import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { isPublicPath } from '@/shared/lib/publicRoutes'

// Níveis de zoom de texto — 100/110/120/130%, aplicados via CSS var
// --a11y-font-scale em vez de um booleano único (achado do widget de
// referência do portfólio, que só tinha ligado/desligado).
export type FontLevel = 0 | 1 | 2 | 3
const FONT_SCALES: Record<FontLevel, number> = { 0: 1, 1: 1.1, 2: 1.2, 3: 1.3 }
const MAX_FONT_LEVEL: FontLevel = 3

// Os 5 ajustes booleanos que viram classe em <html> (ver bloco .a11y-* em
// src/app/index.css) + guia de leitura, que não tem classe própria — é um
// overlay React renderizado condicionalmente pelo AccessibilityWidget.
export type A11yBooleanKey =
  | 'highContrast'
  | 'grayscale'
  | 'noAnimations'
  | 'underlineLinks'
  | 'readableFont'
  | 'readingGuide'

interface A11yState {
  fontLevel: FontLevel
  highContrast: boolean
  grayscale: boolean
  noAnimations: boolean
  underlineLinks: boolean
  readableFont: boolean
  readingGuide: boolean
}

const defaultState: A11yState = {
  fontLevel: 0,
  highContrast: false,
  grayscale: false,
  noAnimations: false,
  underlineLinks: false,
  readableFont: false,
  readingGuide: false,
}

// Mapa só das chaves que viram classe CSS em <html> — readingGuide fica de
// fora (não tem efeito CSS, é renderizado como componente).
const CLASS_MAP: Partial<Record<A11yBooleanKey, string>> = {
  highContrast: 'a11y-high-contrast',
  grayscale: 'a11y-grayscale',
  noAnimations: 'a11y-no-animations',
  underlineLinks: 'a11y-underline-links',
  readableFont: 'a11y-readable-font',
}

const STORAGE_KEY = 'dizpara-a11y'

interface A11yContextValue {
  state: A11yState
  isPublicRoute: boolean
  activeCount: number
  toggle: (key: A11yBooleanKey) => void
  increaseFontLevel: () => void
  decreaseFontLevel: () => void
  reset: () => void
}

const AccessibilityContext = createContext<A11yContextValue | null>(null)

export function AccessibilityProvider({ children }: { children: ReactNode }) {
  const location = useLocation()
  const isPublicRoute = isPublicPath(location.pathname)

  const [state, setState] = useState<A11yState>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (!saved) return defaultState
      const parsed = JSON.parse(saved) as Partial<A11yState>
      const merged = { ...defaultState, ...parsed }
      // Trava fontLevel pro intervalo válido -- achado real de revisão: um
      // valor corrompido/editado à mão no localStorage (ex.: fora de 0-3)
      // iria direto pra --a11y-font-scale sem checagem nenhuma.
      merged.fontLevel = (Math.min(Math.max(Number(merged.fontLevel) || 0, 0), MAX_FONT_LEVEL)) as FontLevel
      return merged
    } catch {
      return defaultState
    }
  })

  // Os ajustes de acessibilidade só existem no site PÚBLICO — o sistema
  // logado tem seu próprio modo escuro (ver AppLayout.tsx) e não deve herdar
  // filtro/escala de fonte de uma preferência pensada pro visitante anônimo.
  // Ao sair do público (entrar no app), limpa tudo do <html>; ao voltar,
  // reaplica a partir do estado salvo — mesmo padrão do dark-mode.
  // useLayoutEffect (não useEffect): mesma razão do AppLayout.tsx -- evita
  // 1 frame pintado com filtro/escala de fonte da rota anterior ainda
  // aplicado durante a troca entre público e sistema logado.
  useLayoutEffect(() => {
    const root = document.documentElement
    if (!isPublicRoute) {
      Object.values(CLASS_MAP).forEach(cls => { if (cls) root.classList.remove(cls) })
      root.style.removeProperty('--a11y-font-scale')
      return
    }

    root.style.setProperty('--a11y-font-scale', String(FONT_SCALES[state.fontLevel]))
    ;(Object.keys(CLASS_MAP) as A11yBooleanKey[]).forEach(key => {
      const cls = CLASS_MAP[key]
      if (cls) root.classList.toggle(cls, state[key])
    })

    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
    } catch {
      // armazenamento indisponível (modo privado, cota cheia) — segue sem persistir
    }
  }, [state, isPublicRoute])

  function toggle(key: A11yBooleanKey) {
    setState(prev => ({ ...prev, [key]: !prev[key] }))
  }

  function increaseFontLevel() {
    setState(prev => ({ ...prev, fontLevel: Math.min(prev.fontLevel + 1, MAX_FONT_LEVEL) as FontLevel }))
  }

  function decreaseFontLevel() {
    setState(prev => ({ ...prev, fontLevel: Math.max(prev.fontLevel - 1, 0) as FontLevel }))
  }

  function reset() {
    setState(defaultState)
  }

  const activeCount =
    (state.fontLevel > 0 ? 1 : 0) +
    (state.highContrast ? 1 : 0) +
    (state.grayscale ? 1 : 0) +
    (state.noAnimations ? 1 : 0) +
    (state.underlineLinks ? 1 : 0) +
    (state.readableFont ? 1 : 0) +
    (state.readingGuide ? 1 : 0)

  return (
    <AccessibilityContext.Provider value={{ state, isPublicRoute, activeCount, toggle, increaseFontLevel, decreaseFontLevel, reset }}>
      {children}
    </AccessibilityContext.Provider>
  )
}

export function useAccessibility(): A11yContextValue {
  const ctx = useContext(AccessibilityContext)
  if (!ctx) throw new Error('useAccessibility deve ser usado dentro de AccessibilityProvider')
  return ctx
}
