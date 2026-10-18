import { useEffect, useRef } from 'react'
import { useSearchParams, useLocation, useNavigate } from 'react-router-dom'
import { useOrg } from '@/app/providers/OrgContext'
import { useTourContext } from './TourProvider'

/** Espera do auto-início. Funciona como debounce: cada re-render dentro da janela reagenda (ver o efeito abaixo). */
const AUTO_START_DELAY_MS = 500
/** "Refazer o tour" na Ajuda navega para /dashboard?startTour=1. */
const START_TOUR_PARAM = 'startTour'

export function TourGate() {
  const {
    tourCompletedAt, tourSkippedAt, isProfileLoading, isProfileError, isActive, start, restart,
  } = useTourContext()
  const { termsState, needsPlan, isOverdue, org } = useOrg()
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const autoStartedRef = useRef(false)

  // Onde o tour NÃO pode abrir (nem sozinho, nem por ?startTour=1):
  // - TermsGate bloqueando (termsState === 'blocking'): o overlay do tour (z-index 10000) ficaria por cima do modal
  //   de termos (9999) e o usuário não conseguiria aceitar nada (achado real da Task 5, testado em Chromium).
  // - Sem plano / em atraso / org suspensa: o AppLayout só deixa /billing e /conta abertas. Todo cadastro novo cai em
  //   /billing?welcome=true; o passo btn-search-leads navega para /leads, o gate devolve para /billing, o AppLayout
  //   remonta o TourProvider do zero e o tour recomeça do passo 1 em loop. A única saída (Pular/Esc) gravava
  //   tour_skipped_at PARA SEMPRE, e o cliente nunca via o tour depois de pagar, justo quando importa (revisão final
  //   da branch do tour, 2026-10-17). Com o bloqueio, o tour abre sozinho assim que o pagamento libera o app.
  // - Rotas /admin: admin de plataforma passa pelo gate sem plano e não é público do tour da organização.
  const isTourAllowedHere = termsState !== 'blocking'
    && !needsPlan
    && !isOverdue
    && !org?.suspended_at
    && !location.pathname.startsWith('/admin')

  // Clique em "Refazer o tour" na Ajuda (página pública, fora do TourProvider) navega pra /dashboard?startTour=1 —
  // aqui, já dentro do app, disparamos de verdade e tiramos SÓ esse parâmetro da URL (o resto da query e o hash
  // ficam). Enquanto o tour não pode abrir aqui, o parâmetro fica na URL: se o bloqueio for o modal de termos, o tour
  // começa assim que o usuário aceitar.
  useEffect(() => {
    if (searchParams.get(START_TOUR_PARAM) !== '1' || !isTourAllowedHere) return
    // Tour já aberto: não reinicia por cima, mas consome o parâmetro do mesmo jeito. A sessão do tour vive no cache do
    // React Query e sobrevive à remontagem (ver useTour), então isActive pode chegar true numa montagem nova (ex.: o
    // usuário saiu do app no meio do tour pelo Voltar do navegador e voltou por "Refazer o tour"). Deixado na URL, o
    // parâmetro re-executaria este efeito na próxima mudança de query desta rota e reabriria o tour depois de encerrado.
    if (!isActive) void restart()
    const remaining = new URLSearchParams(searchParams)
    remaining.delete(START_TOUR_PARAM)
    const query = remaining.toString()
    navigate({ pathname: location.pathname, search: query ? `?${query}` : '', hash: location.hash }, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, isTourAllowedHere])

  // Primeiro login: nunca completou nem pulou o tour.
  useEffect(() => {
    // Uma sessão de tour (automática OU "Refazer o tour") trava o auto-início desta montagem. Sem isso, logo depois
    // de Finalizar/Pular: `isActive` já é false, a gravação no banco + refetch ainda não voltaram (as duas colunas
    // seguem null no cache) e, se isso passasse de AUTO_START_DELAY_MS, o tour reabria do passo 1 (revisão final).
    if (isActive) {
      autoStartedRef.current = true
      return
    }
    if (autoStartedRef.current) return
    // Erro na leitura (ex.: frontend no ar antes da migration 611) é tratado como "ainda carregando": sem saber se o
    // usuário já viu o tour, não abre nada. Abrir seria um overlay bloqueante que ele não consegue dispensar de vez.
    if (isProfileLoading || isProfileError) return
    if (!isTourAllowedHere) return
    if (tourCompletedAt != null || tourSkippedAt != null) return
    // autoStartedRef só vira true DENTRO do callback, não antes de agendar — achado da revisão da Task 5: `start`
    // (e os outros valores de useTourContext()) trocam de identidade a cada render do OrgProvider (hasPermission,
    // navigate, tourProfile são objetos novos a cada render), o que re-executa este efeito. Se a ref virasse true
    // ANTES do timeout disparar, um re-render dentro da janela cancelaria o timer (cleanup) e a guarda
    // `autoStartedRef.current` impediria o reagendamento — o tour nunca mais iniciaria, sem erro nenhum. Assim, vira
    // um debounce natural: todo re-render reagenda, até os renders pararem e o timeout finalmente disparar.
    const t = setTimeout(() => {
      autoStartedRef.current = true
      start()
    }, AUTO_START_DELAY_MS)
    return () => clearTimeout(t)
  }, [isActive, isProfileLoading, isProfileError, isTourAllowedHere, tourCompletedAt, tourSkippedAt, start])

  return null
}
