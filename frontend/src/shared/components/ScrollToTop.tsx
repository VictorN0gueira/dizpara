import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { trackPageView } from '@/shared/lib/analytics'

export function ScrollToTop() {
  const { pathname, search } = useLocation()
  useEffect(() => {
    window.scrollTo(0, 0)
    // page_view do GA a cada rota (no-op se o GA não estiver carregado/consentido)
    trackPageView(pathname + search)
  }, [pathname, search])
  return null
}
