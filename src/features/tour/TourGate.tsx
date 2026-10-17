import { useEffect, useRef } from 'react'
import { useSearchParams, useLocation, useNavigate } from 'react-router-dom'
import { useOrg } from '@/app/providers/OrgContext'
import { useTourContext } from './TourProvider'

export function TourGate() {
  const { tourCompletedAt, tourSkippedAt, isProfileLoading, isActive, start, restart } = useTourContext()
  const { termsState } = useOrg()
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const autoStartedRef = useRef(false)

  // Clique em "Refazer o tour" na Ajuda (página pública, fora do TourProvider)
  // navega pra /dashboard?startTour=1 — aqui, já dentro do app, disparamos de
  // verdade e limpamos o parâmetro da URL.
  useEffect(() => {
    if (searchParams.get('startTour') === '1' && !isActive) {
      void restart()
      navigate(location.pathname, { replace: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  // Primeiro login: nunca completou nem pulou o tour. NÃO inicia se o
  // TermsGate estiver bloqueando a tela (termsState === 'blocking') — o
  // overlay do tour (z-index 10000) ficaria por cima do modal de termos
  // (z-index 9999), escondendo-o sem o usuário conseguir aceitar nada.
  // Achado real da Task 5 (confirmado ao testar em Chromium) — a troca de
  // z-index não resolveria sozinha porque o usuário ainda precisa ACEITAR
  // os termos antes de fazer qualquer outra coisa no app.
  useEffect(() => {
    if (isProfileLoading || isActive || autoStartedRef.current) return
    if (termsState === 'blocking') return
    if (tourCompletedAt == null && tourSkippedAt == null) {
      // autoStartedRef só vira true DENTRO do callback, não antes de
      // agendar — achado da revisão da Task 5: `start` (e os outros
      // valores de useTourContext()) trocam de identidade a cada render
      // do OrgProvider (hasPermission, navigate, tourProfile são objetos
      // novos a cada render), o que re-executa este efeito. Se a ref
      // virasse true ANTES do timeout disparar, um re-render dentro dos
      // 500ms cancelaria o timer (cleanup) e a guarda `autoStartedRef.current`
      // impediria o reagendamento — o tour nunca mais iniciaria, sem erro
      // nenhum. Assim, vira um debounce natural: todo re-render reagenda
      // mais 500ms, até os renders pararem e o timeout finalmente disparar.
      const t = setTimeout(() => {
        autoStartedRef.current = true
        start()
      }, 500)
      return () => clearTimeout(t)
    }
  }, [isProfileLoading, isActive, termsState, tourCompletedAt, tourSkippedAt, start])

  return null
}
